import { productionInternal } from "../production";
import { meteredEnvironment } from "../finops/dispatch";
import { HttpError } from "../http";
import type { AuthUser, Env } from "../types";
import { inspectWav, MAX_BYTES, RATE, sha256 } from "./wav";

export const day=86_400_000;
export const model="gpt-transcribe";
export const price=4500;
export const priceVersion="openai-gpt-transcribe-usd-2026-12-03";
export const preview=(env:Env)=>env.APP_ENV==="staging"&&env.VOICE_PREVIEW_ENABLED==="true"&&
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
export const available=(env:Env)=>Boolean(env.VOICE_AUDIO&&env.VOICE_QUEUE)&&
  (preview(env)||((env.APP_ENV==="staging"||productionInternal(env))&&env.VOICE_PREVIEW_ENABLED!=="true"&&env.VOICE_ENABLED==="true"&&env.VOICE_RELEASE_APPROVED==="true"));
export const external=(env:Env)=>available(env)&&meteredEnvironment(env)&&!preview(env)&&env.VOICE_AI_EGRESS_ENABLED==="true"&&
  env.AI_CORE_ENABLED==="true"&&env.VOICE_MODEL===model;
export const managers=["platform_admin","tenant_admin"];
export const reviewers=["platform_admin","tenant_admin","director","technician"];
export const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

export type Session={user:AuthUser;sessionId:string};
export type ClipRow={tenantId:string;recordingId:string;sourceId:string;key:string;hash:string;startSample:number;endSample:number;
  expiresAt:number;egressRef:string|null;ownerId:string;state:string;originalHash:string;municipality:string};

export function bad(message="Confira os dados informados.") { return new HttpError(400,message); }
export function absent() { return new HttpError(404,"Gravação ou fonte indisponível para esta conta."); }
export function busy() { return new HttpError(409,"A versão, a permissão ou o estado do trabalho mudou. Atualize a página."); }
export function field(value:unknown,max=240) {
  if(typeof value!=="string"||!value.trim()||new TextEncoder().encode(value).length>max||/[\p{Cc}\p{Cf}]/u.test(value)) throw bad();
  return value.trim();
}

export const actorSql=`WITH actor AS (
  SELECT u.id,u.tenant_id,u.role,u.can_approve FROM sessions h
  JOIN users u ON u.id=h.user_id AND u.status='active'
  JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
  WHERE h.id=? AND u.id=? AND u.tenant_id=? AND datetime(h.expires_at)>CURRENT_TIMESTAMP
)`;
export const nowSql="(unixepoch('subsec')*1000)";
export const grantSql=(actor:string,tenant:string,municipality:string,history?:string)=>`EXISTS(SELECT 1 FROM atlas_service_grants g
  WHERE g.tenant_id=${tenant} AND g.actor_id=${actor} AND g.municipality_code=${municipality}
  AND g.valid_from_ms<=${nowSql} AND g.expires_at_ms>${nowSql}
  ${history?"AND ("+history+" IS NULL OR g.history_from_ms<=unixepoch("+history+",'subsec')*1000)":""})`;
export const participant=`a.id IN (s.owner_id,s.reviewer_id) AND ${grantSql("a.id","a.tenant_id","s.municipality")}`;
export const historicalGrant=grantSql("a.id","a.tenant_id","s.municipality","r.aired_at");
export const sourceLive=`s.revoked_ms IS NULL AND s.expires_ms>${nowSql}`;
export const recordingLive=`r.state='ready' AND r.expires_ms>${nowSql}`;
export const ownerLive=`u.status='active' AND u.role IN ('platform_admin','tenant_admin') AND
  ${grantSql("u.id","s.tenant_id","s.municipality","r.aired_at")}`;

export function withActor(env:Env,who:Session,sql:string,...params:unknown[]) {
  return env.DB.prepare(actorSql+sql).bind(who.sessionId,who.user.id,who.user.tenantId,...params);
}
export function clipFromSql() {
  return `SELECT r.tenant_id AS tenantId,r.id AS recordingId,r.source_id AS sourceId,r.object_key AS key,
    x.hash,x.start_sample AS startSample,x.end_sample AS endSample,MIN(s.expires_ms,r.expires_ms) AS expiresAt,
    CASE WHEN ${radioEgressPermit} THEN s.egress_ref END AS egressRef,s.owner_id AS ownerId,x.state,r.hash AS originalHash,s.municipality
    FROM voice_recordings r JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
    JOIN voice_segments x ON x.tenant_id=r.tenant_id AND x.recording_id=r.id`;
}
export function clipForReader(env:Env,who:Session,id:string,start:number) {
  return withActor(env,who,clipFromSql()+` JOIN actor a ON a.tenant_id=r.tenant_id
    WHERE ${participant} AND ${sourceLive} AND ${recordingLive} AND ${historicalGrant} AND r.id=? AND x.start_sample=?`,id,start).first<ClipRow>();
}

export async function readWav(request:Request) {
  if(request.headers.get("content-type")!=="audio/wav"||!request.body) throw new HttpError(415,"Envie WAV PCM mono, 16 kHz, 16 bits.");
  const capacity=request.headers.get("content-length");
  if(capacity!==null&&(!/^\d+$/u.test(capacity)||Number(capacity)>MAX_BYTES)) throw new HttpError(413,"Arquivo acima do limite de dez minutos.");
  const reader=request.body.getReader();
  let length=0;
  const known=capacity===null?null:new Uint8Array(Number(capacity));
  const parts:Uint8Array[]=[];
  try {
    while(true) {
      const {done,value}=await reader.read();
      if(done) break;
      length+=value.byteLength;
      if(length>MAX_BYTES||(known&&length>known.length)){await reader.cancel();throw new HttpError(413,"Tamanho do arquivo inválido.");}
      if(known) known.set(value,length-value.length);
      else parts.push(value);
    }
  } finally {reader.releaseLock();}
  if(known&&length!==known.length) throw bad("Tamanho do arquivo inválido.");
  const audio=known??new Uint8Array(length);
  let cursor=0;
  for(const part of parts){audio.set(part,cursor);cursor+=part.length;}
  try { return {audio,samples:inspectWav(audio)}; }
  catch {throw bad("WAV inválido. Use PCM mono a 16 kHz, com 16 bits e até dez minutos.");}
}

export async function audioFromR2(bucket:R2Bucket,clip:ClipRow) {
  const bytes=(clip.endSample-clip.startSample)*2;
  const [header,data]=await Promise.all([bucket.get(clip.key,{range:{offset:0,length:44}}),
    bucket.get(clip.key,{range:{offset:44+clip.startSample*2,length:bytes}})]);
  if(!header||!data||header.customMetadata?.sha256!==clip.originalHash) throw Error("audio_missing");
  const [prefix,part]=await Promise.all([header.arrayBuffer(),data.arrayBuffer()]);
  if(prefix.byteLength!==44||part.byteLength!==bytes) throw Error("audio_size_mismatch");
  const wav=new Uint8Array(44+bytes);
  wav.set(new Uint8Array(prefix));
  wav.set(new Uint8Array(part),44);
  const view=new DataView(wav.buffer);
  view.setUint32(4,wav.length-8,true);
  view.setUint32(40,bytes,true);
  if(inspectWav(wav)!==bytes/2||await sha256(wav)!==clip.hash) throw Error("audio_hash_mismatch");
  return wav;
}

export function recordAudit(env:Env,who:Session,action:string,id:string,metadata:object) {
  const {user}=who;
  return env.DB.prepare(`INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
    SELECT ?,?,?,?,'voice',?,? WHERE changes()=1`).bind(crypto.randomUUID(),user.tenantId,user.id,action,id,JSON.stringify(metadata));
}
export const radioEgressPermit=`(r.radio_capture=0 OR EXISTS(SELECT 1 FROM radio_directory d
 WHERE d.tenant_id=r.tenant_id AND d.source_id=r.source_id AND d.ai_ref IS NOT NULL
 AND d.revoked_ms IS NULL AND d.expires_ms>${nowSql}))`;
export const maxRecordingSamples=RATE*600;
