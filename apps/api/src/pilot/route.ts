import {productionInternal} from "../production";
import {requireSession} from "../auth";
import {corsHeaders,HttpError,json} from "../http";
import {enforceRequestRate} from "../shield/worker";
import type {AuthUser,Env} from "../types";
import {definitions,evaluate,type Metric} from "./metrics";

const day=86400000;
const loopback=/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u;
export const pilotPreview=(env:Env)=>env.APP_ENV==="staging"&&env.PILOT_PREVIEW_ENABLED==="true"&&
  env.COLLECTION_ENABLED!=="true"&&loopback.test(env.WEB_ORIGIN);
export const pilotReporting=(env:Env,user:AuthUser)=>pilotPreview(env) ||
  (env.PILOT_PREVIEW_ENABLED!=="true" && productionInternal(env) && ["platform_admin","tenant_admin","director"].includes(user.role));
const previewReads=new Set(["/api/health","/api/auth/me","/api/dashboard","/api/municipalities","/api/reports"]);
export function restrictPilotPreview(request:Request,env:Env,path:string){
  if(env.PILOT_PREVIEW_ENABLED!=="true")return;
  const read=(request.method==="GET"||request.method==="OPTIONS")&&previewReads.has(path);
  const session=request.method==="POST"&&["/api/auth/login","/api/auth/logout"].includes(path);
  if(!pilotPreview(env)||new URL(request.url).origin!==env.WEB_ORIGIN||
    (!read&&!session&&!path.startsWith("/api/pilot/")))
    throw new HttpError(404,"Rota indisponível na prévia do piloto.");
}
const accessSql=`WITH me AS (
  SELECT u.id,u.tenant_id,u.role FROM sessions h JOIN users u ON u.id=h.user_id AND u.status='active'
  JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
  WHERE h.id=? AND u.id=? AND u.tenant_id=? AND datetime(h.expires_at)>CURRENT_TIMESTAMP
), permitted AS (
  SELECT p.id,p.start_ms,p.digital_limit,p.radio_limit,a.tenant_id,a.city,a.scope,a.boundary_ref,g.history_from_ms,m.name
  FROM pilot_areas a JOIN me ON me.tenant_id=a.tenant_id JOIN pilot_plans p ON p.id=a.plan_id AND p.synthetic=?
  JOIN atlas_service_grants g ON g.tenant_id=a.tenant_id AND g.actor_id=me.id AND g.municipality_code=a.city
  JOIN municipalities m ON m.ibge_code=a.city
  WHERE g.valid_from_ms<=unixepoch('subsec')*1000 AND g.expires_at_ms>unixepoch('subsec')*1000
)`;
type Area={id:string;start:number;city:string;scope:string;name:string;boundary:string;digitalLimit:number;radioLimit:number};
type Proof={metric:Metric;station:string;version:number;method:string;evidence:string;recordedAt:number;payload:string};
const objectId=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const payableRoles=new Set(["platform_admin","tenant_admin","director"]);

export async function pilotRoute(request:Request,env:Env,user:AuthUser,path:string){
  if(!path.startsWith("/api/pilot/"))return null;
  if(!pilotReporting(env,user)||new URL(request.url).origin!==env.WEB_ORIGIN)
    throw new HttpError(404,"Painel do piloto indisponível.");
  if(request.method!=="GET")throw new HttpError(405,"A prévia é de leitura.");
  const {user:actor,sessionId}=await requireSession(request,env);
  if(actor.id!==user.id||actor.tenantId!==user.tenantId)throw new HttpError(404,"Sessão indisponível.");
  await enforceRequestRate(request,env,"pilot_preview",70,[actor.tenantId,actor.id]);
  const scoped=(query:string,...params:unknown[])=>env.DB.prepare(accessSql+query).bind(sessionId,actor.id,actor.tenantId,Number(pilotPreview(env)),...params);
  const send=(data:unknown)=>json(data,200,corsHeaders(request,env));
  const input=new URL(request.url).searchParams;
  const fromScope="SELECT id,start_ms AS start,city,scope,name,boundary_ref AS boundary,digital_limit AS digitalLimit,radio_limit AS radioLimit FROM permitted";
  if(path==="/api/pilot/areas"&&!input.size){
    const areas=await scoped(fromScope+" ORDER BY id,name LIMIT 101").all<Area>();
    return send({synthetic:pilotPreview(env),areas:areas.results.slice(0,100),partial:areas.results.length>100});
  }
  const plan=input.get("plan"),city=input.get("city"),rawWeek=input.get("week")??"1";
  const week=Number(rawWeek);
  if(path!=="/api/pilot/weekly")throw new HttpError(404,"Consulta indisponível.");
  if(!plan||!objectId.test(plan)||!city||!/^22\d{5}$/.test(city)||!/^[1-5]$/.test(rawWeek)||
    [...input.keys()].some(k=>!["plan","city","week"].includes(k)||input.getAll(k).length!==1))throw new HttpError(400,"Informe plano, município e semana.");
  const area=await scoped(fromScope+" WHERE id=? AND city=?",plan,city).first<Area>();
  if(!area)throw new HttpError(404,"Área indisponível.");
  const from=area.start+(week-1)*7*day,to=Math.min(from+7*day,area.start+30*day);
  const query=`, selected AS (SELECT * FROM permitted WHERE id=? AND city=? AND history_from_ms<=?)`;
  const safe=[plan,city,from] as const;
  const [proofs,sources,cases,finance,access]=await Promise.all([
    scoped(query+` SELECT p.metric,p.station,p.version,p.method,p.evidence,p.recorded_ms AS recordedAt,p.payload
      FROM selected s JOIN pilot_measurements p ON p.plan_id=s.id AND p.tenant_id=s.tenant_id AND p.city=s.city
      JOIN users r ON r.tenant_id=s.tenant_id AND r.id=p.reviewer AND r.status='active' AND r.role IN ('platform_admin','tenant_admin','director')
      JOIN atlas_service_grants g ON g.tenant_id=s.tenant_id AND g.actor_id=r.id AND g.municipality_code=s.city
        AND g.valid_from_ms<=p.recorded_ms AND g.expires_at_ms>unixepoch('subsec')*1000 AND g.history_from_ms<=s.start_ms+(p.week-1)*604800000
      WHERE p.week=? AND p.recorded_ms>=? AND p.recorded_ms<=unixepoch('subsec')*1000
      AND p.version=(SELECT MAX(v.version) FROM pilot_measurements v WHERE v.plan_id=p.plan_id AND v.tenant_id=p.tenant_id
        AND v.city=p.city AND v.week=p.week AND v.metric=p.metric AND v.station=p.station)
      ORDER BY p.metric,p.station`,...safe,week,to).all<Proof>(),
    scoped(` SELECT s.source_id AS id,s.kind,
      CASE WHEN s.kind='digital' THEN d.name ELSE v.station END AS name,s.authorization_ref AS authorization,s.expires_at AS expires,
      CASE WHEN s.valid_from<=unixepoch('subsec')*1000 AND s.expires_at>unixepoch('subsec')*1000 AND
      (d.status='active' AND d.deleted_at IS NULL OR v.revoked_ms IS NULL AND v.expires_ms>unixepoch('subsec')*1000
      AND r.revoked_ms IS NULL AND r.expires_ms>unixepoch('subsec')*1000 AND w.expires_ms>unixepoch('subsec')*1000 AND w.revoked_ms IS NULL)
      THEN 1 ELSE 0 END AS eligible,
      (SELECT COUNT(*) FROM pilot_radio_windows l WHERE l.plan_id=s.plan_id AND l.tenant_id=s.tenant_id AND l.source_id=s.source_id
       AND l.day BETWEEN ? AND ?) AS windows
      FROM permitted p JOIN pilot_sources s ON s.plan_id=p.id AND s.tenant_id=p.tenant_id AND s.city=p.city
      LEFT JOIN sources d ON s.kind='digital' AND d.id=s.source_id AND d.tenant_id=s.tenant_id
      LEFT JOIN voice_sources v ON s.kind='radio' AND v.id=s.source_id AND v.tenant_id=s.tenant_id AND v.municipality=s.city
      LEFT JOIN radio_directory r ON r.tenant_id=v.tenant_id AND r.source_id=v.id AND r.transfer_ref=s.authorization_ref
      LEFT JOIN radio_workers w ON w.tenant_id=r.tenant_id AND w.id=r.worker_id
      WHERE p.id=? AND p.city=? ORDER BY s.kind,s.source_id`,(week-1)*7+1,Math.min(week*7,30),plan,city).all(),
    scoped(query+` SELECT x.status,COUNT(*) AS count FROM selected p JOIN pilot_case_scope x ON x.plan_id=p.id
      AND x.tenant_id=p.tenant_id AND x.city=p.city JOIN cases c ON c.tenant_id=x.tenant_id AND c.id=x.case_id AND c.municipality_code=x.city
      WHERE c.status<>'dismissed' AND c.merged_into IS NULL AND unixepoch(c.created_at,'subsec')*1000>=?
      AND unixepoch(c.created_at,'subsec')*1000<? GROUP BY x.status`,...safe,from,to).all(),
    pilotPreview(env)&&payableRoles.has(actor.role)?scoped(` SELECT t.budget_cents AS cap, totals.monthly_cents AS preliminary,
      CASE WHEN totals.prior_cents IS NOT NULL AND totals.budget_ref IS NOT NULL THEN 1 ELSE 0 END AS reconciled,
      CASE WHEN totals.prior_cents IS NOT NULL AND totals.budget_ref IS NOT NULL AND totals.exposure<totals.monthly_cents
        AND totals.prior_cents+totals.exposure<250000 AND COALESCE(SUM(CASE WHEN c.state<>'released' THEN c.cents END),0)<t.budget_cents
      THEN 'within' ELSE 'blocked' END AS control,
      SUM(CASE WHEN c.state='realized' THEN c.cents END) AS realized,
      SUM(CASE WHEN c.state='committed' THEN c.cents END) AS committed,
      SUM(CASE WHEN c.state='unknown' THEN c.cents END) AS uncertain
      FROM permitted p JOIN pilot_tenants t ON t.plan_id=p.id AND t.tenant_id=p.tenant_id
      JOIN pilot_cost_totals totals ON totals.id=p.id JOIN me ON me.role IN ('platform_admin','tenant_admin','director')
      LEFT JOIN pilot_costs c ON c.plan_id=p.id AND c.tenant_id=p.tenant_id WHERE p.id=? AND p.city=?
      GROUP BY p.id,p.tenant_id`,plan,city).first():null,
    scoped(query+" SELECT 1 FROM selected",...safe).first(),
  ]);
  if(!await scoped(" SELECT 1 FROM permitted WHERE id=? AND city=?",plan,city).first())throw new HttpError(404,"Área indisponível.");
  const items=proofs.results.map(({payload,...proof})=>({...proof,...evaluate(proof.metric,JSON.parse(payload),proof.method)}));
  const precision=items.find(row=>row.metric==="precision"),recall=items.find(row=>row.metric==="recall");
  if(precision&&recall&&(precision.result?.numerator!==recall.result?.numerator||precision.sampleRef!==recall.sampleRef)){
    precision.status="insufficient";recall.status="insufficient";
  }
  return send({area,week,window:{from,to},historicalAccess:!!access,synthetic:pilotPreview(env),operationsEnabled:false,forecast:"shadow_only",
    definitions,items,sources:sources.results,cases:access?cases.results:null,finance,applicationBudgetAuthorized:false});
}
