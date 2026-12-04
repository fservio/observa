import {productionInternal} from "../production";
import type { AuthUser,Env } from "../types";
import { HttpError } from "../http";
import { requireSession } from "../auth";
import { atlasWindow,territorialRelations } from "../atlas/repository";
import { sha256Text } from "../memory/engine";
import { DAY,VERSION,dayEnd,shift,type Daily,type Metric,type Scope } from "./engine";
import { backtest,type Fold } from "./backtest";
import { runForecast,type Repository } from "./service";

export const preview=(env:Env)=>env.APP_ENV==="staging"&&env.FORECAST_PREVIEW_ENABLED==="true"&&
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
export const available=(env:Env)=>preview(env)||(env.FORECAST_PREVIEW_ENABLED!=="true"&&(env.APP_ENV==="staging"||productionInternal(env))&&
  env.FORECAST_ENABLED==="true"&&env.FORECAST_SHADOW_ENABLED==="true");
export const metrics:Record<Metric,{label:string;source:string;roles:readonly string[]}>={
  signals:{label:"Manifestações classificadas",source:"radar-mentions",roles:["tenant_admin","platform_admin","director","operator","technician"]},
  cases:{label:"Casos canônicos",source:"nexus-canonical-cases",roles:["tenant_admin","platform_admin","director","operator"]},
  confirmed_incidents:{label:"Incidentes com primeira confirmação",source:"incident-audit",roles:["tenant_admin","platform_admin","director","operator","technician"]},
  radio_reviews:{label:"Trechos de rádio com primeira revisão",source:"voice-radio-reviews",roles:["tenant_admin","platform_admin","director","technician"]},
};
const role=(user:AuthUser,metric:Metric)=>metrics[metric].roles.includes(user.role);
const epoch="CAST(unixepoch('subsec')*1000 AS INTEGER)";
type Window={tenantId:string;municipalityCode:string;metric:Metric;starts:number};
type Archive={day:string;publishedMs:number;revision:string;basis:string;count:number|null;comparable:number;sourceJson:string};
type Probe={count:number;sources:string;issues:number;detail:number;reached:number;pending:number};
type Session=Awaited<ReturnType<typeof requireSession>>;

const probes:Record<Metric,string>={
  signals:`(SELECT COUNT(DISTINCT m.content_hash) FROM mentions m, w WHERE m.tenant_id=w.tenant AND m.municipality_code=w.city
    AND m.classification_status='completed' AND m.status<>'dismissed' AND julianday(m.captured_at)>=w.begin AND julianday(m.captured_at)<w.end
    AND EXISTS(SELECT 1 FROM radar_expected_sources e WHERE e.tenant_id=w.tenant AND e.municipality_code=w.city AND e.source_id=m.source_id))`,
  cases:`(SELECT COUNT(*) FROM cases c,w WHERE c.tenant_id=w.tenant AND c.municipality_code=w.city AND c.merged_into IS NULL
    AND c.status<>'dismissed' AND julianday(c.created_at)>=w.begin AND julianday(c.created_at)<w.end)`,
  confirmed_incidents:`(SELECT COUNT(*) FROM (
    SELECT e.incident_id,MIN(julianday(json_extract(e.after_json,'$.confirmed_at'))) AS first_confirmed
    FROM incident_events e,w WHERE e.tenant_id=w.tenant AND json_extract(e.after_json,'$.confirmed_by') IS NOT NULL
    GROUP BY e.incident_id) f JOIN operational_incidents i ON i.id=f.incident_id,w
    WHERE i.tenant_id=w.tenant AND i.municipality_code=w.city AND f.first_confirmed>=w.begin AND f.first_confirmed<w.end)`,
  radio_reviews:`(SELECT COUNT(*) FROM (
    SELECT MIN(z.created_ms) AS first_review FROM voice_transcripts z JOIN voice_recordings r
      ON r.tenant_id=z.tenant_id AND r.id=z.recording_id JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id,w
    WHERE r.tenant_id=w.tenant AND r.radio_capture=1 AND s.municipality=w.city AND z.origin='reviewer'
      AND r.state='ready' AND r.expires_ms>${epoch} AND s.revoked_ms IS NULL AND s.expires_ms>${epoch}
    GROUP BY z.recording_id,z.start_sample) f,w WHERE julianday(f.first_review/1000.0,'unixepoch')>=w.begin
    AND julianday(f.first_review/1000.0,'unixepoch')<w.end)`,
};
const expected=`SELECT s.id,json_array(s.type,s.provider,s.base_url,s.scope,s.schedule,s.config_json,s.credential_ref,
    p.approved_host,p.base_minutes,p.enabled) AS revision,s.status FROM radar_expected_sources e
  JOIN sources s ON s.id=e.source_id AND s.tenant_id=e.tenant_id
  LEFT JOIN radar_source_policy p ON p.tenant_id=e.tenant_id AND p.source_id=e.source_id,w
  WHERE e.tenant_id=w.tenant AND e.municipality_code=w.city AND s.deleted_at IS NULL ORDER BY s.id`;
const voiceDirectory=`SELECT d.source_id AS id,d.policy_version AS revision,
  CASE WHEN d.revoked_ms IS NULL AND d.expires_ms>${epoch} AND s.revoked_ms IS NULL AND s.expires_ms>${epoch} THEN 'active' ELSE 'inactive' END AS status
  FROM radio_directory d JOIN voice_sources s ON s.tenant_id=d.tenant_id AND s.id=d.source_id,w
  WHERE d.tenant_id=w.tenant AND s.municipality=w.city ORDER BY d.source_id`;
const jobs=(condition:string,aggregate="COUNT(*)")=>`(SELECT ${aggregate} FROM work_jobs j JOIN radar_expected_sources e
  ON e.tenant_id=j.tenant_id AND e.source_id=j.source_id,w
  WHERE j.tenant_id=w.tenant AND e.municipality_code=w.city AND j.kind='collect_source' AND ${condition}
  AND julianday(j.updated_at)>=w.begin AND julianday(j.updated_at)<w.end)`;

function probeSQL(metric:Metric) {
  const source=metric==="signals"?expected:metric==="radio_reviews"?voiceDirectory:null;
  return `WITH w AS(SELECT ? AS tenant,? AS city,julianday(?) AS begin,julianday(?) AS end),
    measured AS(SELECT ${probes[metric]} AS count,
    ${source?`(SELECT json_group_array(json_object('id',id,'revision',revision,'status',status)) FROM (${source}))`:"'[]'"} AS sources,
    ${metric==="signals"?jobs("j.state='failed'"):0} AS issues,
    ${metric==="signals"?jobs("j.state='completed'"):0} AS detail,
    ${metric==="signals"?jobs("j.state='completed'","COUNT(DISTINCT j.source_id)"):0} AS reached,
    ${metric==="signals"?`(SELECT COUNT(*) FROM mentions m,w WHERE m.tenant_id=w.tenant AND m.municipality_code=w.city
    AND m.status<>'dismissed' AND m.classification_status IN ('pending','processing','failed') AND julianday(m.captured_at)>=w.begin
    AND julianday(m.captured_at)<w.end AND EXISTS(SELECT 1 FROM radar_expected_sources e WHERE e.tenant_id=w.tenant
    AND e.municipality_code=w.city AND e.source_id=m.source_id))`:0} AS pending)`;
}

export async function archiveScope(env:Env,scope:Window,now=Date.now()) {
  const day=lastClosed(now), end=dayEnd(day);
  // A late run uses today's real timestamp. Missed dates are never recreated.
  if(scope.starts>end-DAY) return false;
  const args=[scope.tenantId,scope.municipalityCode,new Date(end-DAY).toISOString(),new Date(end).toISOString()] as const;
  const sql=probeSQL(scope.metric);
  const data=await env.DB.prepare(sql+" SELECT * FROM measured").bind(...args).first<Probe>();
  if(!data) return false;
  const sources=JSON.parse(data.sources) as {id:string;revision:string;status:string}[];
  const basis=await sha256Text(JSON.stringify([VERSION,scope.metric,scope.starts,sources]));
  const manifest=JSON.stringify({source:metrics[scope.metric].source,expectedSources:sources.length,
    successfulJobs:data.detail,sourcesReached:data.reached,failedJobs:data.issues,unclassified:data.pending,scopeStarts:scope.starts,
    refs:await Promise.all(sources.map(async s=>({id:s.id,revision:await sha256Text(s.revision),status:s.status})))});
  const coveragePossible=(scope.metric!=="signals"&&scope.metric!=="radio_reviews")||
    (sources.length>0&&sources.every(s=>s.status==="active")&&data.issues===0&&data.pending===0&&
      (scope.metric!=="signals"||data.reached===sources.length));
  const row=await env.DB.prepare(sql+`, eligible AS(
    SELECT count,EXISTS(SELECT 1 FROM forecast_closures p WHERE p.tenant_id=? AND p.municipality_code=? AND p.metric=?
      AND p.day=? AND p.basis=? AND p.recorded_ms<=${epoch}) AND ?=1 AS usable
    FROM measured WHERE count=? AND sources=? AND issues=? AND detail=? AND reached=? AND pending=?),
    candidate AS(SELECT CASE WHEN count=0 AND usable=0 THEN NULL ELSE count END AS count,usable FROM eligible)
    INSERT INTO forecast_snapshots(tenant_id,municipality_code,metric,day,published_ms,revision,basis,observed_count,comparable,source_json)
    SELECT ?,?,?,?,${epoch},?,?,candidate.count,usable,? FROM candidate
    WHERE EXISTS(SELECT 1 FROM forecast_scopes s JOIN tenants t ON t.id=s.tenant_id AND t.status='active'
      WHERE s.tenant_id=? AND s.municipality_code=? AND s.metric=? AND s.starts_ms=? AND s.revoked_ms IS NULL)
    AND NOT EXISTS(SELECT 1 FROM forecast_snapshots h WHERE h.revision=(
      SELECT revision FROM forecast_snapshots WHERE tenant_id=? AND municipality_code=? AND metric=? AND day=? AND provenance='shadow'
      ORDER BY published_ms DESC LIMIT 1) AND h.basis=? AND h.observed_count IS candidate.count AND h.comparable=candidate.usable
      AND h.source_json=?)
    ON CONFLICT DO NOTHING RETURNING revision`)
    .bind(...args,scope.tenantId,scope.municipalityCode,scope.metric,day,basis,Number(coveragePossible),data.count,data.sources,
      data.issues,data.detail,data.reached,data.pending,scope.tenantId,scope.municipalityCode,scope.metric,day,crypto.randomUUID(),basis,manifest,
      scope.tenantId,scope.municipalityCode,scope.metric,scope.starts,scope.tenantId,scope.municipalityCode,scope.metric,day,basis,manifest).first();
  return !!row;
}

export async function archiveForecast(env:Env) {
  if(!available(env)||env.FORECAST_SHADOW_ENABLED!=="true") return;
  const now=Date.now(), day=lastClosed(now);
  // Bound the scheduler independently of collection. An under-cap oldest cohort is treated first.
  const work=await env.DB.prepare(`SELECT s.tenant_id AS tenantId,s.municipality_code AS municipalityCode,s.metric,s.starts_ms AS starts
    FROM forecast_scopes s JOIN tenants t ON t.id=s.tenant_id AND t.status='active' WHERE s.revoked_ms IS NULL AND s.starts_ms<=?
    ORDER BY COALESCE((SELECT MAX(h.published_ms) FROM forecast_snapshots h WHERE h.tenant_id=s.tenant_id
      AND h.municipality_code=s.municipality_code AND h.metric=s.metric AND h.day=? AND h.provenance='shadow'),0),s.tenant_id,s.municipality_code,s.metric
    LIMIT 16`).bind(dayEnd(day)-DAY,day).all<Window>();
  await Promise.all(work.results.map(scope=>archiveScope(env,scope,now)));
}

export const lastClosed=(now:number)=>new Date(atlasWindow(1,now).endMs-DAY-3*3600000).toISOString().slice(0,10);
function permitted(env:Env,auth:Session,city?:string,metric?:Metric) {
  return env.DB.prepare(`SELECT f.municipality_code AS code,m.name,f.metric,f.starts_ms AS starts,g.history_from_ms AS history
    FROM sessions s JOIN users u ON u.id=s.user_id AND u.status='active'
    JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
    JOIN atlas_service_grants g ON g.actor_id=u.id AND g.tenant_id=u.tenant_id
    JOIN forecast_scopes f ON f.tenant_id=g.tenant_id AND f.municipality_code=g.municipality_code
    JOIN municipalities m ON m.ibge_code=f.municipality_code
    WHERE s.id=? AND u.id=? AND u.tenant_id=? AND u.role=? AND datetime(s.expires_at)>CURRENT_TIMESTAMP
      AND g.valid_from_ms<=${epoch} AND g.expires_at_ms>${epoch} AND f.revoked_ms IS NULL AND f.starts_ms<=${epoch}
      AND (? IS NULL OR f.municipality_code=?) AND (? IS NULL OR f.metric=?)
      AND (f.metric<>'radio_reviews' OR NOT EXISTS(SELECT 1 FROM radio_directory d
        JOIN voice_sources v ON v.tenant_id=d.tenant_id AND v.id=d.source_id WHERE d.tenant_id=f.tenant_id
        AND v.municipality=f.municipality_code AND u.id NOT IN(v.owner_id,v.reviewer_id)))
    ORDER BY m.name,f.metric`).bind(auth.sessionId,auth.user.id,auth.user.tenantId,auth.user.role,city??null,city??null,metric??null,metric??null);
}
type Permission={code:string;name:string;metric:Metric;starts:number;history:number};
export async function options(env:Env,auth:Session) {
  return (await permitted(env,auth).all<Permission>()).results.filter(p=>role(auth.user,p.metric))
    .map(p=>({code:p.code,name:p.name,metric:p.metric,label:metrics[p.metric].label}));
}

const daily=(row:Archive,scope:Scope):Daily=>({
  scope,day:row.day,count:row.comparable?row.count:null,complete:!!row.comparable,comparable:!!row.comparable,
  availableAtMs:row.publishedMs,revision:row.revision,sourceRef:metrics[scope.metric].source,
});
const latest=(rows:Archive[],day:string,asOf:number)=>rows.find(row=>row.day===day&&row.publishedMs<=asOf);
const series=(rows:Archive[],first:string,last:string,asOf:number,scope:Scope)=>{
  const byDay=new Map<string,Archive>();
  for(const row of rows) if(row.day>=first&&row.day<=last&&row.publishedMs<=asOf&&!byDay.has(row.day)) byDay.set(row.day,row);
  return [...byDay.values()].filter(row=>row.basis===scope.basisId).map(row=>daily(row,scope));
};

export async function outlook(env:Env,auth:Session,city:string,metric:Metric,anchor=Date.now()){
  if(!role(auth.user,metric)) throw new HttpError(404,"Série indisponível para este perfil.");
  const before=await permitted(env,auth,city,metric).first<Permission>();
  if(!before) throw new HttpError(404,"Série indisponível no escopo autorizado.");
  const origin=lastClosed(anchor), asOf=anchor;
  const minMs=Math.max(before.history,before.starts);
  const synthetic=preview(env)&&await env.DB.prepare(`SELECT 1 FROM forecast_snapshots WHERE tenant_id=?
    AND municipality_code=? AND metric=? AND provenance='synthetic' LIMIT 1`).bind(auth.user.tenantId,city,metric).first();
  const mode=synthetic?"synthetic":"shadow";
  const raw=await env.DB.prepare(`SELECT day,published_ms AS publishedMs,revision,basis,observed_count AS count,comparable,source_json AS sourceJson
    FROM forecast_snapshots WHERE tenant_id=? AND municipality_code=? AND metric=? AND provenance=?
    AND unixepoch(day||'T00:00:00-03:00')*1000>=? AND day>=? AND day<=? AND published_ms<=?
    ORDER BY day DESC,published_ms DESC LIMIT 2001`).bind(auth.user.tenantId,city,metric,mode,minMs,shift(origin,-365),origin,anchor).all<Archive>();
  const rows=raw.results;
  if(rows.length>2000) throw new HttpError(409,"Arquivo de revisões acima do limite de análise.");
  const current=latest(rows,origin,asOf);
  const scope:Scope={tenantId:auth.user.tenantId,municipalityCode:city,areaId:"atlas-"+city,metric,basisId:current?.basis??"unavailable"};
  const actor={tenantId:auth.user.tenantId,actorId:auth.user.id};
  const repo:Repository={
    authorize:async(a,s)=>{
      if(a.tenantId!==auth.user.tenantId||a.actorId!==auth.user.id||s.municipalityCode!==city||s.metric!==metric) return false;
      const access=await permitted(env,auth,city,metric).first<Permission>();
      return access?.history===before.history&&access.starts===before.starts;
    },
    history:async()=>series(rows,shift(origin,-27),origin,asOf,scope),
  };
  const prediction=await runForecast(actor,{scope,originDay:origin,asOfMs:asOf,enabled:true},true,repo);
  const folds:Fold[]=[];
  // Historical as-of is fixed at 04:00 the next civil day. A missed snapshot is excluded.
  const oldest=rows.at(-1)?.day;
  if(oldest) for(let day=shift(oldest,27); shift(day,7)<=origin&&folds.length<52; day=shift(day,7)){
    const cutoff=dayEnd(day)+4*3600000;
    folds.push({request:{scope,originDay:day,asOfMs:cutoff,enabled:true},
      history:series(rows,shift(day,-27),day,cutoff,scope),
      actuals:series(rows,shift(day,1),shift(day,7),asOf,scope)});
  }
  // Four early folds are diagnostic only. Never fit parameters on the final sample.
  const calibration=backtest(scope,folds.slice(0,4),asOf), result=backtest(scope,folds.slice(4),asOf);
  const passes=result.eligibleFolds>=12 && result.improvement!==null && result.improvement>=0.1 &&
    result.byHorizon.every(h=>!!h.baseline&&!!h.candidate&&h.candidate.mae<=h.baseline.mae) &&
    !!result.baseline&&!!result.candidate&&Math.abs(result.candidate.bias)<=Math.abs(result.baseline.bias);
  const history=Array.from({length:28},(_,i)=>{
    const day=shift(origin,i-27), row=latest(rows,day,asOf);
    return {day,value:row?.count??null,quality:!row?"missing":row.basis!==scope.basisId?"different_basis":row.comparable?"comparable":"partial",
      revision:row?.revision??null,basis:row?.basis??null,publishedMs:row?.publishedMs??null,
      source:row?JSON.parse(row.sourceJson):null};
  });
  const nexus=synthetic?null:await territorialRelations(env,auth.user,{code:city,historyFrom:minMs},atlasWindow(7,anchor));
  if(!await repo.authorize(actor,scope)) throw new HttpError(409,"O acesso mudou durante a consulta.");
  const {manifests,...evaluation}=result;
  return {scope:{municipality:before.name,code:city,metric,label:metrics[metric].label,area:scope.areaId,basis:scope.basisId},
    origin,updated:asOf,version:VERSION,preview:preview(env),synthetic:!!synthetic,history,
    projection:prediction.status==="ready"?{points:prediction.points.map(({day,baseline,central,lowerScenario,upperScenario})=>({
      day,baseline,...(passes?{central,lowerScenario,upperScenario}:{})})),trend:prediction.trend,anomaly:prediction.anomaly}:null,
    decision:prediction.status!=="ready"?"descriptive":passes?"candidate_shadow":"baseline",
    calibration:{folds:calibration.folds,eligible:calibration.eligibleFolds},evaluation,manifests,nexus};
}
