import { requireSession } from "../auth";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env } from "../types";
import { absent, audioFromR2, available, bad, busy, clipForReader, day, external, field, grantSql, historicalGrant, managers, nowSql,
  participant, preview, readWav, recordAudit, recordingLive, sourceLive, uuid, withActor, type Session } from "./access";
import { RATE, sha256, segmentWav } from "./wav";
import { topicHints } from "./topics";
import { enqueueVoice, type VoiceJob } from "./worker";

const manager="a.role IN ('platform_admin','tenant_admin')";
const reviewer="a.can_approve=1 AND a.role IN ('platform_admin','tenant_admin','director','technician')";
function auditResult(result:D1Result) {
  if(!result.success || result.meta.changes<1) throw busy();
}
function code(value:unknown) {
  if(typeof value!=="string"||!/^22\d{5}$/u.test(value)) throw bad("Informe um código IBGE de município do Piauí.");
  return value;
}

async function createSource(env:Env,who:Session,body:Record<string,unknown>) {
  if(!managers.includes(who.user.role)||body.publicBroadcast!==true) throw new HttpError(403,"O cadastro exige administrador e autorização para gravação de transmissão pública.");
  const station=field(body.station), program=field(body.program), provenance=field(body.provenance,400);
  const rights=field(body.rightsRef), reviewerId=field(body.reviewerId,128), municipality=code(body.municipality);
  const egress=body.egressRef?field(body.egressRef):null, expires=Date.parse(String(body.expires));
  const days=body.retentionDays;
  if(!Number.isFinite(expires)||expires<=Date.now()||expires>Date.now()+366*day||
    typeof days!=="number"||!Number.isInteger(days)||days<1||days>90) throw bad("Confira vigência e prazo de retenção de 1 a 90 dias.");
  if(egress&&!external(env)) throw bad("O envio externo está desabilitado nesta instalação.");
  const id=crypto.randomUUID();
  const write=withActor(env,who,`INSERT INTO voice_sources(tenant_id,id,owner_id,reviewer_id,station,program,provenance,municipality,
    rights_ref,egress_ref,expires_ms,retention_days,created_ms)
    SELECT a.tenant_id,?,a.id,v.id,?,?,?,?,?,?,?,?,${nowSql} FROM actor a JOIN users v ON v.tenant_id=a.tenant_id
    JOIN municipalities m ON m.ibge_code=?
    WHERE ${manager} AND v.id=? AND v.id<>a.id AND v.status='active' AND v.can_approve=1
    AND v.role IN ('platform_admin','tenant_admin','director','technician')
    AND ${grantSql("a.id","a.tenant_id","m.ibge_code")} AND ${grantSql("v.id","a.tenant_id","m.ibge_code")}`,
    id,station,program,provenance,municipality,rights,egress,expires,days,municipality,reviewerId);
  const [recorded]=await env.DB.batch([write,recordAudit(env,who,"voice.source_created",id,{municipality,external:!!egress})]);
  auditResult(recorded);
  return {id};
}

async function overview(env:Env,who:Session) {
  const [sources,recordings,people,locations]=await Promise.all([
    withActor(env,who,`SELECT s.id,s.station,s.program,s.provenance,s.municipality,s.rights_ref AS rightsRef,
      s.expires_ms AS expires,s.retention_days AS retentionDays,(s.owner_id=a.id AND ${manager}) AS manage,
      (s.reviewer_id=a.id AND ${reviewer}) AS review,(s.egress_ref IS NOT NULL) AS egress,
      (s.revoked_ms IS NOT NULL OR s.expires_ms<=${nowSql}) AS inactive
      FROM actor a JOIN voice_sources s ON s.tenant_id=a.tenant_id WHERE ${participant} ORDER BY s.created_ms DESC LIMIT 100`).all(),
    withActor(env,who,`SELECT r.id,r.source_id AS sourceId,s.station,s.program,r.samples,r.aired_at AS airedAt,r.bytes,
      r.process_elapsed_ms AS processingMs,r.created_ms AS created,r.expires_ms AS expires,
      (SELECT COUNT(*) FROM voice_segments x WHERE x.tenant_id=r.tenant_id AND x.recording_id=r.id) AS segments
      FROM actor a JOIN voice_recordings r ON r.tenant_id=a.tenant_id JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
      WHERE ${participant} AND ${sourceLive} AND ${recordingLive} AND ${historicalGrant} ORDER BY r.created_ms DESC LIMIT 100`).all(),
    withActor(env,who,`SELECT v.id,v.name FROM actor a JOIN users v ON v.tenant_id=a.tenant_id
      WHERE ${manager} AND v.id<>a.id AND v.status='active' AND v.can_approve=1 AND v.role IN
      ('platform_admin','tenant_admin','director','technician') ORDER BY v.name LIMIT 100`).all(),
    withActor(env,who,`SELECT m.ibge_code AS id,m.name FROM actor a JOIN municipalities m
      WHERE ${manager} AND ${grantSql("a.id","a.tenant_id","m.ibge_code")} ORDER BY m.name LIMIT 224`).all(),
  ]);
  return {sources:sources.results,recordings:recordings.results,reviewers:people.results,municipalities:locations.results,
    preview:preview(env),manage:managers.includes(who.user.role),egressAvailable:external(env),
    finance:who.user.role==="platform_admin"&&who.user.canApprove};
}

async function ingest(request:Request,env:Env,who:Session,sourceId:string) {
  if(!managers.includes(who.user.role)) throw absent();
  const permitted=await withActor(env,who,`SELECT 1 FROM actor a JOIN voice_sources s ON s.tenant_id=a.tenant_id
    WHERE ${participant} AND ${sourceLive} AND s.owner_id=a.id AND ${manager} AND s.id=?`,sourceId).first();
  if(!permitted) throw absent();
  let originRef;
  try {originRef=field(decodeURIComponent(request.headers.get("X-Observa-Voice-Origin")??""),320);}
  catch {throw bad("Informe a referência de origem da gravação.");}
  const airHeader=request.headers.get("X-Observa-Voice-Aired");
  const air=airHeader?Date.parse(airHeader):null;
  if(air!==null&&(!Number.isFinite(air)||air>Date.now())) throw bad("O horário de transmissão precisa estar no passado ou em branco.");
  const started=Date.now();
  const {audio,samples}=await readWav(request);
  const hash=await sha256(audio);
  const id=crypto.randomUUID(), key="voice/"+id+".wav";
  const authorized=`${participant} AND ${sourceLive} AND s.owner_id=a.id AND ${manager}`;
  const write=await withActor(env,who,`INSERT INTO voice_recordings(tenant_id,id,source_id,object_key,hash,samples,bytes,origin_ref, aired_at,
      created_ms,expires_ms,state)
    SELECT a.tenant_id,?,s.id,?,?,?,?,?,?,${nowSql},MIN(s.expires_ms,${nowSql}+s.retention_days*86400000),'uploading'
    FROM actor a JOIN voice_sources s ON s.tenant_id=a.tenant_id WHERE s.id=? AND ${authorized}
    AND ?+(SELECT COALESCE(SUM(bytes),0) FROM voice_recordings WHERE tenant_id=a.tenant_id AND state<>'purged')<=1073741824
    AND (SELECT COUNT(*) FROM voice_recordings p WHERE p.tenant_id=a.tenant_id AND p.state='uploading'
      AND p.created_ms>${nowSql}-600000)<2 ON CONFLICT DO NOTHING`,
    id,key,hash,samples,audio.byteLength,originRef,air===null?null:new Date(air).toISOString(),sourceId,audio.byteLength).run();
  if(write.meta.changes!==1) {
    const prior=await withActor(env,who,`SELECT r.id FROM actor a JOIN voice_sources s ON s.tenant_id=a.tenant_id
      JOIN voice_recordings r ON r.tenant_id=s.tenant_id AND r.source_id=s.id
      WHERE s.id=? AND ${authorized} AND ${recordingLive} AND ${historicalGrant} AND r.hash=?`,sourceId,hash).first<{id:string}>();
    if(prior) return {...prior,duplicate:true};
    throw busy();
  }
  await env.VOICE_AUDIO!.put(key,audio.buffer,{httpMetadata:{contentType:"audio/wav"},customMetadata:{sha256:hash}});
  const jobs:VoiceJob[]=[];
  const manifest:D1PreparedStatement[]=[];
  for(const part of segmentWav(audio)) {
    jobs.push({kind:"voice",tenantId:who.user.tenantId,recordingId:id,startSample:part.startSample});
    manifest.push(env.DB.prepare(`INSERT INTO voice_segments(tenant_id,recording_id,start_sample,end_sample,hash,state)
      SELECT r.tenant_id,r.id,?,?,?,'queued' FROM voice_recordings r WHERE r.tenant_id=? AND r.id=? AND r.state='ready'`)
      .bind(part.startSample,part.endSample,await sha256(part.audio),who.user.tenantId,id));
  }
  const finalize=withActor(env,who,`UPDATE voice_recordings SET state='ready',processed_ms=${nowSql},process_elapsed_ms=?
    WHERE id=? AND state='uploading' AND expires_ms>${nowSql} AND EXISTS(SELECT 1 FROM actor a
      JOIN voice_sources s ON s.tenant_id=a.tenant_id AND s.id=voice_recordings.source_id
      WHERE a.tenant_id=voice_recordings.tenant_id AND ${authorized}
      AND ${grantSql("a.id","a.tenant_id","s.municipality","voice_recordings.aired_at")})`,Date.now()-started,id);
  const [committed]=await env.DB.batch([finalize,recordAudit(env,who,"voice.recording_ingested",id,{samples,segments:jobs.length}),...manifest]);
  if(committed.meta.changes!==1) {
    await env.VOICE_AUDIO!.delete(key);
    throw busy();
  }
  let queued=true;
  try {await enqueueVoice(env,jobs);} catch {queued=false;}
  return {id,duplicate:false,dispatched:queued};
}

async function detail(env:Env,who:Session,id:string) {
  const base=` FROM actor a JOIN voice_recordings r ON r.tenant_id=a.tenant_id
    JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id`;
  const visible=` WHERE ${participant} AND ${sourceLive} AND ${recordingLive} AND ${historicalGrant} AND r.id=?`;
  const record=await withActor(env,who,`SELECT r.id,r.hash,r.samples,r.aired_at AS airedAt,r.origin_ref AS originRef,r.bytes,
    r.process_elapsed_ms AS processingMs,r.expires_ms AS expires,s.station,s.program,s.municipality,s.rights_ref AS rightsRef,
    (s.reviewer_id=a.id AND ${reviewer}) AS canReview`+base+visible,id).first();
  if(!record) throw absent();
  const rows=await withActor(env,who,`SELECT x.start_sample AS startSample,x.end_sample AS endSample,x.hash,x.state,
      z.version,z.origin,z.text,z.text_hash AS textHash,z.created_ms AS revisedAt,v.name AS reviewer,
      p.request_id AS jobId,p.reserved_micro_usd AS reserved,p.charged_micro_usd AS charged,p.state AS billing
    `+base+`
    JOIN voice_segments x ON x.tenant_id=r.tenant_id AND x.recording_id=r.id
    LEFT JOIN voice_transcripts z ON z.tenant_id=x.tenant_id AND z.recording_id=x.recording_id AND z.start_sample=x.start_sample
    LEFT JOIN users v ON v.tenant_id=z.tenant_id AND v.id=z.reviewer_id
    LEFT JOIN ai_audio_runs p ON p.tenant_id=x.tenant_id AND p.recording_id=x.recording_id AND p.start_sample=x.start_sample
    `+visible+" ORDER BY x.start_sample,z.version DESC",id).all<{startSample:number;endSample:number;origin:string|null;text:string|null}>();
  if(!rows.results.length) throw absent();
  return {record,rows:rows.results.map(row=>({...row,
    hints:row.text&&row.origin==="reviewer"?topicHints({text:row.text,recordingId:id,startSample:row.startSample,endSample:row.endSample}):[],
  }))};
}

async function review(env:Env,who:Session,id:string,start:number,body:{expected?:unknown;text?:unknown}) {
  if(typeof body.expected!=="number"||!Number.isSafeInteger(body.expected)||body.expected<0||body.expected>=20||
    typeof body.text!=="string"||new TextEncoder().encode(body.text).length>24000||body.text.includes("\x00")) throw bad();
  const text=body.text.trim();
  const hash=await sha256(new TextEncoder().encode(text));
  const result=withActor(env,who,`INSERT INTO voice_transcripts
    (tenant_id,recording_id,start_sample,version,origin,text,text_hash,reviewer_id,created_ms)
    SELECT r.tenant_id,r.id,x.start_sample,?,'reviewer',?,?,a.id,${nowSql} FROM actor a
    JOIN voice_recordings r ON r.tenant_id=a.tenant_id JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
    JOIN voice_segments x ON x.tenant_id=r.tenant_id AND x.recording_id=r.id
    WHERE r.id=? AND x.start_sample=? AND a.id=s.reviewer_id AND a.id<>s.owner_id AND ${reviewer}
    AND ${participant} AND ${sourceLive} AND ${recordingLive} AND ${historicalGrant} AND x.state NOT IN ('queued','processing','failed','blocked')
    AND ?=COALESCE((SELECT MAX(z.version) FROM voice_transcripts z WHERE z.tenant_id=r.tenant_id AND z.recording_id=r.id AND z.start_sample=x.start_sample),0)`,
    body.expected+1,text,hash,id,start,body.expected);
  const [recorded]=await env.DB.batch([result,recordAudit(env,who,"voice.transcript_reviewed",id,{start,version:body.expected+1})]);
  auditResult(recorded);
  return {version:body.expected+1};
}

async function reconcile(env:Env,who:Session,body:{id?:string;amount?:number;reference?:string}) {
  if(who.user.role!=="platform_admin"||!who.user.canApprove) throw new HttpError(403,"A conciliação exige permissão financeira.");
  const {id,amount,reference}=body;
  if(typeof id!=="string"||!/^[a-f0-9]{64}$/u.test(id)||typeof amount!=="number"||!Number.isSafeInteger(amount)||amount<0||amount>1e9||
    typeof reference!=="string"||!/^[a-zA-Z0-9_:-]{8,128}$/u.test(reference)) throw bad("Informe o valor e a referência individual do provedor.");
  const result=withActor(env,who,`UPDATE OR IGNORE ai_audio_runs AS p SET state='reconciled',charged_micro_usd=?,
    reconciled_by=(SELECT id FROM actor),provider_reference=?,finalized_ms=${nowSql}
    WHERE request_id=? AND tenant_id=(SELECT a.tenant_id FROM actor a WHERE a.role='platform_admin' AND a.can_approve=1)
    AND (state IN ('estimated','unknown') OR (state='reserved' AND created_ms<${nowSql}-180000))
    AND NOT EXISTS(SELECT 1 FROM ai_core_runs r WHERE r.tenant_id=p.tenant_id AND r.provider_reference=?)
    AND NOT EXISTS(SELECT 1 FROM semantic_runs r WHERE r.tenant_id=p.tenant_id AND r.provider_reference=?)`,
    amount,reference,id,reference,reference);
  const [recorded]=await env.DB.batch([result,recordAudit(env,who,"voice.billing_reconciled",id,{amount})]);
  auditResult(recorded);
  return {reconciled:true};
}

export async function voiceRoute(request:Request,env:Env,user:AuthUser,path:string) {
  if(!path.startsWith("/api/voice/")) return null;
  if(!available(env)) throw absent();
  const who=await requireSession(request,env);
  if(who.user.id!==user.id||who.user.tenantId!==user.tenantId) throw absent();
  const get=request.method==="GET", post=request.method==="POST";
  const send=(body:unknown,status=200)=>json(body,status,corsHeaders(request,env));
  if(post) await enforceRequestRate(request,env,"voice_write",30,[user.tenantId,user.id]);
  if(path==="/api/voice/overview"&&get) return send(await overview(env,who));
  if(path==="/api/voice/sources"&&post) return send(await createSource(env,who,await readJson(request)),201);
  if(path==="/api/voice/reconcile"&&post) return send(await reconcile(env,who,await readJson(request)));
  if(path==="/api/voice/finance"&&get) {
    if(user.role!=="platform_admin"||!user.canApprove) throw new HttpError(403,"Permissão financeira necessária.");
    const data=await withActor(env,who,`SELECT p.request_id AS id,p.day,p.model,p.samples,p.state,p.charged_micro_usd AS charged,
      p.reserved_micro_usd AS reserved,p.price_version AS tariff FROM actor a JOIN ai_audio_runs p ON p.tenant_id=a.tenant_id
      WHERE a.role='platform_admin' AND a.can_approve=1 ORDER BY p.created_ms DESC LIMIT 100`).all();
    return send({runs:data.results});
  }
  if(path==="/api/voice/search"&&post) {
    const term=field((await readJson<{term?:string}>(request)).term,160);
    if(term.length<2) throw bad("Informe pelo menos dois caracteres.");
    const result=await withActor(env,who,`SELECT r.id,s.station,s.program,x.start_sample AS startSample,z.version,z.origin
      FROM actor a JOIN voice_recordings r ON r.tenant_id=a.tenant_id
      JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
      JOIN voice_segments x ON x.tenant_id=r.tenant_id AND x.recording_id=r.id
      JOIN voice_transcripts z ON z.tenant_id=r.tenant_id AND z.recording_id=r.id AND z.start_sample=x.start_sample
      WHERE ${participant} AND ${sourceLive} AND ${recordingLive} AND ${historicalGrant} AND (
        instr(lower(z.text),lower(?))>0 OR instr(lower(s.station),lower(?))>0 OR instr(lower(s.program),lower(?))>0)
      AND z.version=(SELECT MAX(w.version) FROM voice_transcripts w WHERE w.tenant_id=z.tenant_id AND w.recording_id=r.id
        AND w.start_sample=x.start_sample) ORDER BY r.created_ms DESC,x.start_sample LIMIT 40`,term,term,term).all();
    return send({matches:result.results});
  }
  const source=path.match(/^\/api\/voice\/sources\/([^/]+)\/(recordings|revoke)$/u);
  if(source&&post&&uuid.test(source[1])) {
    if(source[2]==="recordings") {
      await enforceRequestRate(request,env,"voice_upload",4,[user.tenantId,user.id]);
      return send(await ingest(request,env,who,source[1]),201);
    }
    await readJson(request);
    const write=withActor(env,who,`UPDATE voice_sources AS s SET revoked_ms=${nowSql} WHERE id=? AND revoked_ms IS NULL
      AND EXISTS(SELECT 1 FROM actor a WHERE a.tenant_id=s.tenant_id AND a.id=s.owner_id AND ${manager})`,source[1]);
    const [recorded]=await env.DB.batch([write,recordAudit(env,who,"voice.source_revoked",source[1],{})]);
    auditResult(recorded);
    return send({revoked:true});
  }
  const pathMatch=path.match(/^\/api\/voice\/recordings\/([^/]+)(?:\/(\d+)\/(audio|review))?$/u);
  if(!pathMatch||!uuid.test(pathMatch[1])) throw absent();
  const [,id,position,action]=pathMatch;
  if(!action&&get) return send(await detail(env,who,id));
  const start=Number(position);
  if(!Number.isSafeInteger(start)||start<0||start>=RATE*600) throw absent();
  if(action==="review"&&post) return send(await review(env,who,id,start,await readJson(request)),201);
  if(action==="audio"&&get) {
    const clip=await clipForReader(env,who,id,start);
    if(!clip) throw absent();
    await enforceRequestRate(request,env,"voice_audio",60,[user.tenantId,user.id]);
    const audio=await audioFromR2(env.VOICE_AUDIO!,clip);
    const current=await clipForReader(env,who,id,start);
    if(!current||current.hash!==clip.hash) throw absent();
    return new Response(new Uint8Array(audio),{headers:{"Content-Type":"audio/wav","Content-Length":String(audio.length),
      "Cache-Control":"private, no-store","Cross-Origin-Resource-Policy":"same-origin"}});
  }
  throw new HttpError(405,"Método indisponível.");
}
