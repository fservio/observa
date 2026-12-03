import type { Env } from "../types";
import { ingestRadio, type Manifest, type WorkerIdentity } from "../voice/radio-ingest";
import { available as voiceAvailable, external, grantSql, nowSql, type ClipRow } from "../voice/access";
import { sha256 } from "../voice/wav";
import { enqueueVoice } from "../voice/worker";
import { enforceRequestRate } from "../shield/worker";
import { json } from "../http";

export const radioPreview=(env:Env)=>env.APP_ENV==="staging"&&env.RADIO_PREVIEW_ENABLED==="true"&&
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
const released=(env:Env)=>env.APP_ENV==="staging"&&env.RADIO_RELEASE_APPROVED==="true"&&!radioPreview(env);
export const radioAvailable=(env:Env)=>voiceAvailable(env)&&
  (radioPreview(env)||(released(env)&&env.RADIO_INGEST_ENABLED==="true"));
const captureEnabled=(env:Env)=>released(env)&&env.RADIO_CAPTURE_ENABLED==="true";

export type RadioWindow={days:number[];start:string;end:string};
type Service=WorkerIdentity&{tokenHash:string};
type Policy={sourceId:string;station:string;municipality:string;stream:string;format:"mp3"|"aac";windows:string;
  authorizationId:string;version:string;expires:number;retentionDays:number;maxBytes:number};
const joins=`FROM radio_workers w JOIN radio_directory d ON d.tenant_id=w.tenant_id AND d.worker_id=w.id
  JOIN voice_sources s ON s.tenant_id=d.tenant_id AND s.id=d.source_id
  JOIN tenants t ON t.id=w.tenant_id AND t.status='active'
  JOIN users u ON u.id=s.owner_id AND u.tenant_id=s.tenant_id AND u.status='active' AND u.role IN ('platform_admin','tenant_admin')`;
const live=`w.tenant_id=? AND w.id=? AND w.token_hash=? AND w.revoked_ms IS NULL AND w.expires_ms>${nowSql}
  AND s.revoked_ms IS NULL AND s.expires_ms>${nowSql} AND d.revoked_ms IS NULL AND d.expires_ms>${nowSql}
  AND ${grantSql("u.id","s.tenant_id","s.municipality")}`;
const policies=`SELECT d.source_id AS sourceId,s.station,s.municipality,d.stream_url AS stream,d.format,d.windows_json AS windows,
  d.authorization_id AS authorizationId,d.policy_version AS version,MIN(d.expires_ms,s.expires_ms) AS expires,
  s.retention_days AS retentionDays,d.max_bytes AS maxBytes ${joins} WHERE ${live}`;
const actorArgs=(actor:Service)=>[actor.tenantId,actor.workerId,actor.tokenHash] as const;

async function authenticate(env:Env,req:Request) {
  const auth=req.headers.get("Authorization");
  if(req.headers.has("Origin")||!auth||!/^Bearer [a-f0-9]{64}$/u.test(auth)) return null;
  const hash=await sha256(new TextEncoder().encode(auth.slice(7)));
  const result=await env.DB.prepare(`SELECT w.tenant_id AS tenantId,w.id AS workerId FROM radio_workers w JOIN tenants t
    ON t.id=w.tenant_id AND t.status='active' WHERE w.token_hash=? AND w.revoked_ms IS NULL AND w.expires_ms>${nowSql}`)
    .bind(hash).first<WorkerIdentity>();
  return result?{...result,tokenHash:hash}:null;
}

function inWindow(received:number,seconds:number,windows:RadioWindow[]) {
  const current=new Date(received-3*3600000), day=(current.getUTCDay()+6)%7;
  const offset=current.getUTCHours()*3600+current.getUTCMinutes()*60+current.getUTCSeconds();
  const convert=(hm:string)=>+hm.slice(0,2)*3600+(+hm.slice(3))*60;
  return [0,1].some(back=>windows.some(w=>{
    const a=convert(w.start),b=convert(w.end)+(w.end<w.start?86400:0);
    const t=offset+back*86400;
    return w.days.includes((day+7-back)%7)&&t>=a+seconds&&t<=b;
  }));
}
function samePolicy(env:Env,actor:Service,m:Manifest) {
  return env.DB.prepare(policies+" AND d.source_id=? AND d.authorization_id=? AND d.policy_version=?")
    .bind(...actorArgs(actor),m.sourceId,m.authorizationId,m.policyVersion).first<Policy>();
}
async function authorize(env:Env,actor:Service,m:Manifest) {
  const received=Date.parse(m.receivedAt), policy=await samePolicy(env,actor,m);
  return !!policy&&received<=policy.expires&&received<=Date.now()+15_000&&received>=Date.now()-Math.min(policy.retentionDays,2)*86_400_000
    && inWindow(received,m.endSample/16000,JSON.parse(policy.windows) as RadioWindow[]);
}
const condition=(alias:string)=>`EXISTS(SELECT 1 ${joins} WHERE ${live} AND d.source_id=${alias}.source_id
  AND d.authorization_id=? AND d.policy_version=?)`;

type Existing={voiceId:string;key:string;hash:string;fingerprint:string;state:string;bytes:number};
function existing(env:Env,actor:Service,m:Manifest) {
  return env.DB.prepare(`SELECT r.id AS voiceId,r.object_key AS key,r.hash,i.fingerprint,r.state,r.bytes
    FROM radio_intake i JOIN voice_recordings r ON r.tenant_id=i.tenant_id AND r.id=i.recording_id
    WHERE i.tenant_id=? AND i.id=?`).bind(actor.tenantId,m.recordingId).first<Existing>();
}

async function accept(env:Env,actor:Service,m:Manifest,audio:Uint8Array):Promise<"accepted"|"duplicate"|"conflict"|"denied"> {
  const canonical=JSON.stringify(Object.fromEntries(Object.entries(m).sort(([a],[b])=>a.localeCompare(b))));
  const fingerprint=await sha256(new TextEncoder().encode(canonical));
  let row=await existing(env,actor,m);
  const guards=[...actorArgs(actor),m.authorizationId,m.policyVersion] as const;
  if(!row) {
    const id=crypto.randomUUID(), key="voice/"+id+".wav";
    const init=env.DB.prepare(`INSERT INTO voice_recordings(tenant_id,id,source_id,object_key,hash,samples,bytes,
       aired_at,origin_ref,created_ms,expires_ms,state,radio_capture)
       SELECT d.tenant_id,?,d.source_id,?,?,?,?,NULL,?,${nowSql},
       MIN(s.expires_ms,d.expires_ms,?+s.retention_days*86400000),'uploading',1
       ${joins} WHERE ${live} AND d.source_id=? AND d.authorization_id=? AND d.policy_version=?
       AND NOT EXISTS(SELECT 1 FROM radio_intake i WHERE i.tenant_id=d.tenant_id AND
         (i.id=? OR (i.source_id=d.source_id AND i.capture_session=? AND i.clip_index=?)))
       AND ?<=d.max_bytes-COALESCE((SELECT SUM(bytes) FROM voice_recordings r WHERE r.tenant_id=d.tenant_id
         AND r.source_id=d.source_id AND r.radio_capture=1 AND r.state<>'purged'),0)
       AND ?<=4294967296-COALESCE((SELECT SUM(bytes) FROM voice_recordings r WHERE r.tenant_id=d.tenant_id
         AND r.radio_capture=1 AND r.state<>'purged'),0)`).bind(id,key,m.audioHash,m.endSample,audio.length,"Captação radiofônica · "+m.captureSession,
         Date.parse(m.receivedAt),...actorArgs(actor),m.sourceId,m.authorizationId,m.policyVersion,
         m.recordingId,m.captureSession,m.clipIndex,audio.length,audio.length);
    const journal=env.DB.prepare(`INSERT INTO radio_intake(tenant_id,id,recording_id,source_id,manifest_json,fingerprint,
      capture_session,clip_index,received_ms,created_ms) SELECT ?,?,?,?,?,?,?,?,?,${nowSql} WHERE changes()=1`)
      .bind(actor.tenantId,m.recordingId,id,m.sourceId,canonical,fingerprint,m.captureSession,m.clipIndex,Date.parse(m.receivedAt));
    await env.DB.batch([init,journal]);
    row=await existing(env,actor,m);
  }
  if(!row) {
    const conflict=await env.DB.prepare(`SELECT 1 FROM radio_intake WHERE tenant_id=? AND source_id=? AND capture_session=? AND clip_index=?`)
      .bind(actor.tenantId,m.sourceId,m.captureSession,m.clipIndex).first();
    return conflict?"conflict":"denied";
  }
  if(row.fingerprint!==fingerprint||row.bytes!==audio.length||row.hash!==m.audioHash) return "conflict";
  if(!["uploading","ready"].includes(row.state)||!await authorize(env,actor,m)) return "denied";
  const ready=row.state==="ready";
  let committed=false;
  const bucket=env.VOICE_AUDIO!;
  if(!ready) {
    await bucket.put(row.key,audio,{onlyIf:new Headers({"If-None-Match":"*"}),sha256:m.audioHash,
      customMetadata:{sha256:m.audioHash},httpMetadata:{contentType:"audio/wav"}});
  }
  const stored=await bucket.head(row.key);
  if(!stored||stored.size!==audio.length||stored.customMetadata?.sha256!==m.audioHash||
    stored.checksums.toJSON().sha256!==m.audioHash) throw Error("radio_object_integrity");
  if(!ready) {
    const update=env.DB.prepare(`UPDATE voice_recordings AS r SET state='ready',processed_ms=${nowSql},
      process_elapsed_ms=${nowSql}-created_ms WHERE tenant_id=? AND id=? AND state='uploading' AND expires_ms>${nowSql}
      AND ${condition("r")}`).bind(actor.tenantId,row.voiceId,...guards);
    const segment=env.DB.prepare(`INSERT INTO voice_segments(tenant_id,recording_id,start_sample,end_sample,hash,state)
      SELECT ?,?,0,?,?,'queued' WHERE changes()=1`).bind(actor.tenantId,row.voiceId,m.endSample,m.audioHash);
    const outbox=env.DB.prepare(`INSERT INTO radio_outbox(tenant_id,recording_id,status,created_ms)
      SELECT ?,?,'pending',${nowSql} WHERE changes()=1`).bind(actor.tenantId,row.voiceId);
    const [result]=await env.DB.batch([update,segment,outbox]);
    committed=result.meta.changes===1;
  }
  const latest=await env.DB.prepare(`SELECT r.id FROM voice_recordings r JOIN radio_outbox o
    ON o.tenant_id=r.tenant_id AND o.recording_id=r.id WHERE r.tenant_id=? AND r.id=? AND r.state='ready'
    AND r.expires_ms>${nowSql} AND ${condition("r")}`).bind(actor.tenantId,row.voiceId,...guards).first();
  return latest?(committed?"accepted":"duplicate"):"denied";
}

export async function dispatchRadio(env:Env) {
  if(!radioAvailable(env)) return;
  const pending=await env.DB.prepare(`SELECT o.tenant_id AS tenantId,o.recording_id AS recordingId FROM radio_outbox o
    JOIN voice_recordings r ON r.tenant_id=o.tenant_id AND r.id=o.recording_id
    WHERE o.status='pending' AND r.state='ready' AND r.expires_ms>${nowSql} ORDER BY o.created_ms LIMIT 24`).all<Pick<ClipRow,"tenantId"|"recordingId">>();
  if(!pending.results.length) return;
  await enqueueVoice(env,pending.results.map(row=>({kind:"voice",...row,startSample:0})));
  await env.DB.batch(pending.results.map(row=>env.DB.prepare(`UPDATE radio_outbox SET status='sent',sent_ms=${nowSql},attempts=attempts+1
    WHERE tenant_id=? AND recording_id=? AND status='pending'`).bind(row.tenantId,row.recordingId)));
}

export async function radioService(request:Request,env:Env,path:string) {
  if(path!=="/api/internal/radio/ingest"&&path!=="/api/internal/radio/config") return null;
  if(!radioAvailable(env)) return json({error:"disabled"},404);
  await enforceRequestRate(request,env,"radio_service_ip",480);
  const actor=await authenticate(env,request);
  if(!actor) return json({error:"unauthorized"},401);
  await enforceRequestRate(request,env,"radio_service_worker",240,[actor.tenantId,actor.workerId]);
  if(path.endsWith("/config")) {
    if(request.method!=="GET") return json({error:"method"},405);
    const enabled=captureEnabled(env);
    const rows=enabled?(await env.DB.prepare(policies+" ORDER BY s.station LIMIT 100").bind(...actorArgs(actor)).all<Policy>()).results:[];
    return json({tenant_id:actor.tenantId,enabled,delivery_enabled:enabled,valid_until:new Date(Date.now()+30_000).toISOString(),
      stations:rows.map(p=>({id:p.sourceId,name:p.station,municipality:p.municipality,stream_url:p.stream,
        enabled:true,capture_authorized:true,transfer_authorized:true,authorization_id:p.authorizationId,policy_version:p.version,
        expires_at:new Date(p.expires).toISOString(),retention_days:Math.min(2,p.retentionDays),format:p.format,
        timezone:"America/Fortaleza",windows:JSON.parse(p.windows)}))});
  }
  const response=await ingestRadio(request,{now:Date.now,authenticate:async()=>actor,
    authorize:(_,m)=>authorize(env,actor,m),accept:(_,m,bytes)=>accept(env,actor,m,bytes)},true);
  if(response.ok) await dispatchRadio(env).catch(()=>{console.warn("radio.outbox_pending");});
  return response;
}

export function canAuthorizeRadioAI(env:Env) {
  return external(env)&&captureEnabled(env);
}
