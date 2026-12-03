import {requireSession} from "../auth";
import {HttpError,corsHeaders,json,readJson} from "../http";
import {enforceRequestRate} from "../shield/worker";
import type {AuthUser,Env} from "../types";
import {day,field,grantSql,managers,nowSql,recordAudit,sourceLive,uuid,withActor,type Session} from "../voice/access";
import {canAuthorizeRadioAI,radioAvailable,radioPreview,type RadioWindow} from "./service";
const principal="a.role IN ('tenant_admin','platform_admin')";
const days=Array.from({length:7},(_,i)=>i);
const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/u;

function urlForRadio(raw:unknown) {
  if(typeof raw!=="string"||raw.length>2048||/[^\x21-\x7e]|\\/u.test(raw)||!/^https:\/\//u.test(raw)) throw new HttpError(400,"Use o endereço direto HTTPS da emissora.");
  let url:URL;
  try {url=new URL(raw);} catch {throw new HttpError(400,"Endereço de stream inválido.");}
  if(url.protocol!=="https:"||url.port||url.username||url.password||/[?#]/u.test(raw)||
     !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/u.test(url.hostname)||
     /(?:^|\.)radio-ao-vivo\.com$/u.test(url.hostname)) throw new HttpError(400,"Endereço de stream recusado.");
  return url.href;
}

function windows(value:unknown):RadioWindow[] {
  if(!Array.isArray(value)||value.length<1||value.length>30) throw new HttpError(400,"Informe até 30 janelas semanais.");
  return value.map(w=>{
    if(!w||typeof w!=="object"||Object.keys(w).length!==3||!Array.isArray(w.days)||!w.days.length||
      !w.days.every((d:unknown)=>typeof d==="number"&&days.includes(d))||new Set(w.days).size!==w.days.length||
      typeof w.start!=="string"||typeof w.end!=="string"||!time.test(w.start)||!time.test(w.end)||w.start===w.end)
      throw new HttpError(400,"Janela semanal inválida.");
    return {days:w.days,start:w.start,end:w.end};
  });
}

async function change(env:Env,who:Session,query:D1PreparedStatement,action:string,id:string,...more:D1PreparedStatement[]) {
  const [result]=await env.DB.batch([query,recordAudit(env,who,action,id,{}),...more]);
  if(result.meta.changes!==1) throw new HttpError(409,"A política, a fonte ou a autorização mudou.");
}

async function overview(env:Env,who:Session) {
  const [voice,workers,stations,metrics]=await Promise.all([
    withActor(env,who,`SELECT s.id,s.station,s.program,s.municipality,s.expires_ms AS expires
      FROM actor a JOIN voice_sources s ON s.tenant_id=a.tenant_id AND s.owner_id=a.id
      WHERE ${principal} AND ${sourceLive} AND ${grantSql("a.id","a.tenant_id","s.municipality")}
      AND NOT EXISTS(SELECT 1 FROM radio_directory d WHERE d.tenant_id=s.tenant_id AND d.source_id=s.id)
      ORDER BY s.station LIMIT 100`).all(),
    withActor(env,who,`SELECT w.id,w.expires_ms AS expires,w.revoked_ms AS revoked FROM actor a JOIN radio_workers w
      ON w.tenant_id=a.tenant_id AND w.owner_id=a.id WHERE ${principal} ORDER BY w.id LIMIT 100`).all(),
    withActor(env,who,`SELECT d.source_id AS id,s.station,s.program,s.municipality,d.worker_id AS worker,d.format,
      d.authorization_id AS authorization,d.transfer_ref AS transferRef,d.ai_ref IS NOT NULL AS ai,d.policy_version AS version,
      d.windows_json AS windows,MIN(d.expires_ms,s.expires_ms) AS expires,d.max_bytes AS maxBytes,
      (d.revoked_ms IS NOT NULL OR s.revoked_ms IS NOT NULL OR w.revoked_ms IS NOT NULL OR
       MIN(d.expires_ms,s.expires_ms,w.expires_ms)<=${nowSql}) AS inactive
      FROM actor a JOIN radio_directory d ON d.tenant_id=a.tenant_id
      JOIN voice_sources s ON s.tenant_id=d.tenant_id AND s.id=d.source_id AND s.owner_id=a.id
      JOIN radio_workers w ON w.tenant_id=d.tenant_id AND w.id=d.worker_id
      WHERE ${principal} AND ${grantSql("a.id","a.tenant_id","s.municipality")} ORDER BY s.station LIMIT 100`).all(),
    withActor(env,who,`, observed AS (
      SELECT i.source_id,i.capture_session,i.clip_index,i.received_ms,r.samples,r.bytes,r.state,r.processed_ms,
        o.status,x.state AS processing,p.charged_micro_usd,p.state AS billing,
        LAG(i.clip_index) OVER(PARTITION BY i.source_id,i.capture_session ORDER BY i.clip_index) AS previous_index
      FROM actor a JOIN radio_intake i ON i.tenant_id=a.tenant_id
      JOIN voice_sources s ON s.tenant_id=i.tenant_id AND s.id=i.source_id AND s.owner_id=a.id
      JOIN voice_recordings r ON r.tenant_id=i.tenant_id AND r.id=i.recording_id
      LEFT JOIN radio_outbox o ON o.tenant_id=i.tenant_id AND o.recording_id=i.recording_id
      LEFT JOIN voice_segments x ON x.tenant_id=i.tenant_id AND x.recording_id=i.recording_id AND x.start_sample=0
      LEFT JOIN ai_audio_runs p ON p.tenant_id=i.tenant_id AND p.recording_id=i.recording_id AND p.start_sample=0
      WHERE ${principal} AND ${grantSql("a.id","a.tenant_id","s.municipality")} AND i.created_ms>=${nowSql}-86400000)
      SELECT source_id AS id,COUNT(processed_ms) AS accepted,MAX(CASE WHEN processed_ms IS NOT NULL THEN received_ms END) AS latest,
      SUM(CASE WHEN processed_ms IS NOT NULL THEN samples ELSE 0 END)/16000.0 AS seconds,
      SUM(CASE WHEN state<>'purged' THEN bytes ELSE 0 END) AS storedLastDay,
      SUM(CASE WHEN processed_ms IS NOT NULL THEN MAX(0,clip_index-COALESCE(previous_index,-1)-1) ELSE 0 END) AS gaps,
      SUM(CASE WHEN status='pending' OR processing='queued' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN processing IN ('failed','blocked','unknown') OR state='purging' OR processed_ms IS NULL THEN 1 ELSE 0 END) AS failures,
      MAX(processed_ms-received_ms) AS maxLatencyMs,
      SUM(charged_micro_usd) AS cost,SUM(CASE WHEN billing IS NOT NULL AND billing<>'reconciled' THEN 1 ELSE 0 END) AS estimates
      FROM observed GROUP BY source_id`).all(),
  ]);
  return {voice:voice.results,workers:workers.results,stations:stations.results,metrics:metrics.results,
    preview:radioPreview(env),aiAvailable:canAuthorizeRadioAI(env)};
}

async function worker(env:Env,who:Session,raw:Record<string,unknown>) {
  const id=field(raw.id,100), hash=raw.hash, expires=Date.parse(String(raw.expires));
  if(!/^[a-zA-Z0-9_-]{1,100}$/u.test(id)||typeof hash!=="string"||!/^[a-f0-9]{64}$/u.test(hash)||
    !Number.isFinite(expires)||expires<Date.now()+60_000||expires>Date.now()+day) throw new HttpError(400,"Informe SHA-256 e validade de até 24 horas.");
  const query=withActor(env,who,`INSERT INTO radio_workers(tenant_id,id,token_hash,expires_ms,owner_id,updated_ms)
    SELECT a.tenant_id,?,?,?,a.id,${nowSql} FROM actor a WHERE ${principal}
    ON CONFLICT(tenant_id,id) DO UPDATE SET token_hash=excluded.token_hash,expires_ms=excluded.expires_ms,
      revoked_ms=NULL,updated_ms=excluded.updated_ms WHERE radio_workers.owner_id=excluded.owner_id AND radio_workers.token_hash<>excluded.token_hash`,
    id,hash,expires);
  try {await change(env,who,query,"radio.worker_rotated",id);}
  catch(error) {if(error instanceof HttpError) throw error;throw new HttpError(409,"A credencial já está registrada ou indisponível.");}
  return {id};
}

async function station(env:Env,who:Session,raw:Record<string,unknown>) {
  const source=field(raw.sourceId),workerId=field(raw.workerId),rights=field(raw.authorizationId),transfer=field(raw.transferRef);
  const ai=raw.aiRef?field(raw.aiRef):null;
  const parsedWindows=windows(raw.windows),expires=Date.parse(String(raw.expires));
  const stream=urlForRadio(raw.stream),format=raw.format,maxBytes=raw.maxBytes;
  if(!uuid.test(source)||!/^[a-zA-Z0-9_-]{1,100}$/u.test(rights)||!["mp3","aac"].includes(String(format))||raw.approved!==true||
    !Number.isFinite(expires)||expires<=Date.now()||expires>Date.now()+366*day||!Number.isSafeInteger(maxBytes)||Number(maxBytes)<4_000_000||
    Number(maxBytes)>4_294_967_296||(ai&&!canAuthorizeRadioAI(env))) throw new HttpError(400,"Confira a autorização, a vigência e a cota da fonte.");
  const version=crypto.randomUUID(), query=withActor(env,who,`INSERT INTO radio_directory(
    tenant_id,source_id,worker_id,stream_url,format,authorization_id,transfer_ref,ai_ref,policy_version,
    windows_json,expires_ms,max_bytes,created_ms)
    SELECT a.tenant_id,s.id,w.id,?,?,?,?,?,?,?,?,?,${nowSql} FROM actor a JOIN voice_sources s ON s.tenant_id=a.tenant_id AND s.owner_id=a.id
    JOIN radio_workers w ON w.tenant_id=a.tenant_id AND w.owner_id=a.id
    WHERE ${principal} AND s.id=? AND w.id=? AND ${sourceLive} AND w.revoked_ms IS NULL AND w.expires_ms>${nowSql}
    AND ${grantSql("a.id","a.tenant_id","s.municipality")} AND (? IS NULL OR s.egress_ref IS NOT NULL) ON CONFLICT DO NOTHING`,
    stream,format,rights,transfer,ai,version,JSON.stringify(parsedWindows),expires,maxBytes,source,workerId,ai);
  await change(env,who,query,"radio.directory_created",source);
  return {id:source,version};
}

export async function radioDirectory(request:Request,env:Env,user:AuthUser,path:string) {
  if(!path.startsWith("/api/radio/")) return null;
  if(!radioAvailable(env)) throw new HttpError(404,"Radio Command Center indisponível.");
  if(!managers.includes(user.role)) throw new HttpError(403,"O catálogo exige permissão administrativa.");
  const who=await requireSession(request,env);
  if(who.user.id!==user.id||who.user.tenantId!==user.tenantId) throw new HttpError(409,"A sessão mudou.");
  const send=(data:unknown,status=200)=>json(data,status,corsHeaders(request,env));
  if(request.method==="GET"&&path==="/api/radio/overview") return send(await overview(env,who));
  if(request.method!=="POST") throw new HttpError(405,"Método indisponível.");
  await enforceRequestRate(request,env,"radio_management",30,[user.tenantId,user.id]);
  if(path==="/api/radio/workers") return send(await worker(env,who,await readJson(request)),201);
  if(path==="/api/radio/directory") return send(await station(env,who,await readJson(request)),201);
  const target=path.match(/^\/api\/radio\/(workers|directory)\/([a-zA-Z0-9_-]{1,100})\/revoke$/u);
  if(!target) throw new HttpError(404,"Registro indisponível.");
  await readJson(request);
  if(target[1]==="workers") {
    const update=withActor(env,who,`UPDATE radio_workers AS w SET revoked_ms=${nowSql} WHERE w.id=? AND w.revoked_ms IS NULL
      AND EXISTS(SELECT 1 FROM actor a WHERE a.tenant_id=w.tenant_id AND a.id=w.owner_id AND ${principal})`,target[2]);
    await change(env,who,update,"radio.worker_revoked",target[2]);
  } else {
    const update=withActor(env,who,`UPDATE radio_directory AS d SET revoked_ms=${nowSql} WHERE d.source_id=? AND d.revoked_ms IS NULL
      AND EXISTS(SELECT 1 FROM actor a JOIN voice_sources s ON s.tenant_id=a.tenant_id AND s.owner_id=a.id
        WHERE a.tenant_id=d.tenant_id AND s.id=d.source_id AND ${principal})`,target[2]);
    const expire=env.DB.prepare(`UPDATE voice_recordings SET expires_ms=MIN(expires_ms,${nowSql})
      WHERE radio_capture=1 AND tenant_id=? AND source_id=? AND changes()=1`).bind(user.tenantId,target[2]);
    await change(env,who,update,"radio.directory_revoked",target[2],expire);
  }
  return send({revoked:true});
}
