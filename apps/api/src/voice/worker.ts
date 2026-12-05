import {productionInternal} from "../production";
import {claimMeteredDispatch} from "../finops/dispatch";
import { reserveCost, runVoice, type AudioGrant } from "./engine";
import { sha256 } from "./wav";
import { audioFromR2, available, clipFromSql, external, model, nowSql, ownerLive, price, priceVersion,
  recordingLive, radioEgressPermit, sourceLive, uuid, type ClipRow } from "./access";
import { resolveAIEnv } from "../ai-settings";
import { openAITranscriber } from "./openai-provider";
import type { Env } from "../types";

export type VoiceJob={kind:"voice";tenantId:string;recordingId:string;startSample:number};
const joins=` JOIN users u ON u.id=s.owner_id AND u.tenant_id=r.tenant_id
  JOIN tenants t ON t.id=r.tenant_id AND t.status='active'`;
const active=`${sourceLive} AND ${recordingLive} AND ${ownerLive}`;
function query(env:Env,job:VoiceJob,sql:string,...parameters:unknown[]) {
  return env.DB.prepare(sql).bind(job.tenantId,job.recordingId,job.startSample,...parameters);
}
const segment=`tenant_id=? AND recording_id=? AND start_sample=?`;

export function voiceJobs(input:unknown):input is VoiceJob {
  if(!input||typeof input!=="object") return false;
  const x=input as VoiceJob;
  return Object.keys(input).length===4&&x.kind==="voice"&&typeof x.tenantId==="string"&&/^[a-z0-9_-]{1,128}$/iu.test(x.tenantId)&&
    typeof x.recordingId==="string"&&uuid.test(x.recordingId)&&Number.isSafeInteger(x.startSample)&&x.startSample>=0&&x.startSample<9_600_000;
}

export async function enqueueVoice(env:Env,jobs:VoiceJob[]) {
  if(!jobs.length) return;
  await env.VOICE_QUEUE!.sendBatch(jobs.map(body=>({body,contentType:"json"})));
}

export async function runVoiceJob(env:Env,job:VoiceJob, transport:typeof fetch=fetch) {
  if(!available(env)||!voiceJobs(job)) return;
  const live=()=>query(env,job,clipFromSql()+joins+
    ` WHERE r.tenant_id=? AND r.id=? AND x.start_sample=? AND ${active}`).first<ClipRow>();
  const clip=await live();
  if(!clip) {
    await query(env,job,`UPDATE voice_segments SET state='blocked' WHERE ${segment} AND state='queued'`).run();
    return;
  }
  if(clip.state!=="queued") return;
  const audio=await audioFromR2(env.VOICE_AUDIO!,clip);
  if(!external(env)||!clip.egressRef) {
    const latest=await live();
    await env.DB.prepare(`UPDATE voice_segments SET state=? WHERE ${segment} AND state='queued'`)
      .bind(latest?"local":"blocked",job.tenantId,job.recordingId,job.startSample).run();
    return;
  }

  const prefs=await resolveAIEnv(env,job.tenantId);
  if(!prefs.OPENAI_API_KEY) {
    await query(env,job,`UPDATE voice_segments SET state='blocked' WHERE ${segment} AND state='queued'`).run();
    return;
  }
  const key={tenantId:job.tenantId,userId:clip.ownerId};
  let reservation:string|undefined;
  let sent=false;
  try {
    await runVoice({
      now:Date.now,
      grant:async()=>{
        const latest=await live();
        if (!latest || latest.ownerId!==key.userId || (latest.state!=="queued"&&!(latest.state==="processing"&&reservation))) return null;
        const g:AudioGrant={tenantId:latest.tenantId,recordingId:latest.recordingId,revision:latest.originalHash,sourceId:latest.sourceId,
          audioHash:latest.hash,startSample:latest.startSample,endSample:latest.endSample,model,authorized:true,
          externalProcessing:!!latest.egressRef&&external(env),expiresAt:latest.expiresAt};
        return g;
      },
      audio:async()=>audio,
      reserve:async(tenant,id,amount)=>{
        if(tenant!==job.tenantId||amount!==reserveCost(clip.endSample-clip.startSample,price)) return false;
        const statement=env.DB.prepare(`INSERT INTO ai_audio_runs(
          tenant_id, request_id, day, recording_id,start_sample,model,samples,price_version,reserved_micro_usd,charged_micro_usd,state,created_ms)
          SELECT r.tenant_id,?,date('now'),r.id,x.start_sample,?,x.end_sample-x.start_sample,?,?,?,'reserved',${nowSql}
          FROM voice_recordings r JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
          JOIN voice_segments x ON x.tenant_id=r.tenant_id AND x.recording_id=r.id ${joins}
          JOIN ai_core_tenant_settings b ON b.tenant_id=r.tenant_id AND b.enabled=1
          WHERE r.tenant_id=? AND r.id=? AND x.start_sample=? AND x.hash=? AND ${active}
          AND x.state='queued' AND s.egress_ref IS NOT NULL AND ${radioEgressPermit} AND ?<= b.daily_micro_usd-COALESCE(
            (SELECT SUM(charged_micro_usd) FROM ai_usage_charges WHERE tenant_id=b.tenant_id AND day=date('now')),0)
          AND (SELECT COUNT(*) FROM ai_audio_runs a WHERE a.tenant_id=r.tenant_id AND a.state='reserved' AND a.created_ms>${nowSql}-120000)<2
          ON CONFLICT DO NOTHING`).bind(id,model,priceVersion,amount,amount,job.tenantId,job.recordingId,job.startSample,clip.hash,amount);
        const update=query(env,job,`UPDATE voice_segments SET state='processing' WHERE ${segment} AND state='queued' AND changes()=1`);
        const [result,marked]=await env.DB.batch([statement,update]);
        if(!result.success || result.meta.changes<1) return false;
        reservation=id;
        if(marked.meta.changes!==1) throw Error("reservation_mismatch");
        return true;
      },
      transcribe:async(bytes,requested)=>{
        if(!reservation)throw Error("reservation_missing");
        await claimMeteredDispatch(env,job.tenantId,"transcription",reservation);
        sent=true;
        return openAITranscriber(prefs.OPENAI_API_KEY!,model,transport)(bytes,requested);
      },
      complete:async(_actor,grant,result)=>{
        const textHash=await sha256(new TextEncoder().encode(result.text));
        const write=env.DB.prepare(`INSERT INTO voice_transcripts (tenant_id,recording_id,start_sample,version,origin,text,text_hash,created_ms)
          SELECT r.tenant_id,r.id,x.start_sample,1,'machine',?,?,${nowSql}
          FROM voice_recordings r JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
          JOIN voice_segments x ON x.tenant_id=r.tenant_id AND x.recording_id=r.id ${joins}
          JOIN ai_audio_runs a ON a.tenant_id=r.tenant_id AND a.request_id=? AND a.state='reserved'
          WHERE r.tenant_id=? AND r.id=? AND x.start_sample=? AND x.hash=? AND x.state='processing' AND ${active}
          AND s.egress_ref IS NOT NULL AND ${radioEgressPermit} AND NOT EXISTS(SELECT 1 FROM voice_transcripts v WHERE v.tenant_id=r.tenant_id
            AND v.recording_id=r.id AND v.start_sample=x.start_sample)`)
          .bind(result.text,textHash,result.key,job.tenantId,job.recordingId,job.startSample,grant.audioHash);
        const mark=query(env,job,`UPDATE voice_segments SET state='transcribed' WHERE ${segment} AND changes()=1`);
        const settle=env.DB.prepare(`UPDATE ai_audio_runs SET state='estimated',finalized_ms=${nowSql}
          WHERE tenant_id=? AND request_id=? AND state='reserved' AND changes()=1`).bind(job.tenantId,result.key);
        const [transcript,segmentResult,ledger]=await env.DB.batch([write,mark,settle]);
        return [transcript,segmentResult,ledger].every(row=>row.success && row.meta.changes>0);
      },
    },key,{recordingId:job.recordingId,revision:clip.originalHash,startSample:job.startSample},
    {enabled:true,egressEnabled:true,rateMicroUsdPerMinute:price,model});
  } catch(error) {
    if(!reservation) {
      if(error instanceof Error&&["budget_or_duplicate","not_authorized","authorization_changed"].includes(error.message)) {
        await query(env,job,`UPDATE voice_segments SET state='blocked' WHERE ${segment} AND state='queued'
          AND NOT EXISTS(SELECT 1 FROM ai_audio_runs a WHERE a.tenant_id=voice_segments.tenant_id
          AND a.recording_id=voice_segments.recording_id AND a.start_sample=voice_segments.start_sample)`).run();
        return;
      }
      throw error;
    }
    const ledger=env.DB.prepare(`UPDATE ai_audio_runs SET state=?,charged_micro_usd=CASE WHEN ?=0 THEN 0 ELSE charged_micro_usd END,
      finalized_ms=${nowSql} WHERE tenant_id=? AND request_id=? AND state='reserved'`)
      .bind(sent?"unknown":"void",Number(sent),job.tenantId,reservation);
    const mark=env.DB.prepare(`UPDATE voice_segments SET state=? WHERE ${segment} AND changes()=1`)
      .bind(sent?"unknown":"blocked",job.tenantId,job.recordingId,job.startSample);
    await env.DB.batch([ledger,mark]);
  }
}

export async function maintainVoice(env:Env) {
  if((env.APP_ENV!=="staging"&&!productionInternal(env))||!env.VOICE_AUDIO) return;
  const work=await env.DB.prepare(`SELECT 1 WHERE
    EXISTS(SELECT 1 FROM voice_recordings WHERE state IN ('ready','uploading','purging')) OR
    EXISTS(SELECT 1 FROM ai_audio_runs WHERE state='reserved')`).first();
  if(!work) return;
  await env.DB.batch([
    env.DB.prepare(`UPDATE ai_audio_runs SET state='unknown',finalized_ms=${nowSql}
      WHERE state='reserved' AND created_ms<=${nowSql}-180000`),
    env.DB.prepare(`UPDATE voice_segments SET state='unknown' WHERE state='processing' AND EXISTS(
      SELECT 1 FROM ai_audio_runs a WHERE a.tenant_id=voice_segments.tenant_id AND a.recording_id=voice_segments.recording_id
      AND a.start_sample=voice_segments.start_sample AND a.state='unknown')`),
  ]);
  const stale=await env.DB.prepare(`UPDATE voice_recordings SET state='purging'
    WHERE rowid IN (SELECT r.rowid FROM voice_recordings r JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
      WHERE (r.state='ready' AND (r.expires_ms<=${nowSql} OR s.revoked_ms IS NOT NULL OR s.expires_ms<=${nowSql}))
      OR (r.state='uploading' AND r.created_ms<${nowSql}-600000) OR r.state='purging' LIMIT 20)
    RETURNING tenant_id AS tenantId,id,object_key AS key,radio_capture AS radio`).all<{tenantId:string;id:string;key:string;radio:number}>();
  for(const row of stale.results){
    await env.VOICE_AUDIO.delete(row.key);
    const extra=row.radio?[
      env.DB.prepare("UPDATE radio_outbox SET status='expired' WHERE tenant_id=? AND recording_id=? AND status='pending'").bind(row.tenantId,row.id),
      env.DB.prepare(`INSERT OR IGNORE INTO radio_disposals VALUES(?,?,${nowSql})`).bind(row.tenantId,row.id),
    ]:[];
    await env.DB.batch([
      ...extra,
      env.DB.prepare("DELETE FROM voice_transcripts WHERE tenant_id=? AND recording_id=?").bind(row.tenantId,row.id),
      env.DB.prepare(`UPDATE voice_recordings SET state='purged',origin_ref='retention',aired_at=NULL
        WHERE tenant_id=? AND id=? AND state='purging'`).bind(row.tenantId,row.id),
    ]);
  }
  if(available(env)){
    const jobs=await env.DB.prepare(`SELECT 'voice' AS kind,x.tenant_id AS tenantId,x.recording_id AS recordingId,x.start_sample AS startSample
      FROM voice_segments x JOIN voice_recordings r ON r.tenant_id=x.tenant_id AND r.id=x.recording_id
      WHERE x.state='queued' AND r.state='ready' AND (r.radio_capture=0 OR EXISTS(SELECT 1 FROM radio_outbox o
        WHERE o.tenant_id=r.tenant_id AND o.recording_id=r.id AND o.status='sent' AND o.sent_ms<${nowSql}-300000)) ORDER BY r.created_ms LIMIT 32`).all<VoiceJob>();
    await enqueueVoice(env,jobs.results);
  }
}

export async function failedVoiceJob(env:Env,job:VoiceJob) {
  if(!voiceJobs(job)) return;
  await query(env,job,`UPDATE voice_segments SET state='failed' WHERE ${segment} AND state='queued'`).run();
}
