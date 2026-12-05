import { resolveAIEnv } from "./ai-settings";
import { PRICE_VERSION, TEXT_MODEL } from "./ai-core/config";
import { minimizePublicMessage } from "./ai-core/source";
import { applyClassificationPolicy, CLASSIFICATION_POLICY_VERSION, normalizeComparable } from "./classification-policy";
import { createSafetyIdentifier } from "./classification-service";
import { matchMonitoringTerms, normalizeText } from "./collectors/common";
import { hasPiauiEvidence } from "./collectors/direct-web";
import { radarExecutionAllowed } from "./radar/gateway";
import { claimMeteredDispatch, meteredEnvironment } from "./finops/dispatch";
import { corroboratedMunicipality, corroboratedPiauiScope, listMunicipalities, municipalityKey } from "./geography";
import { HttpError } from "./http";
import { hasWeakPublicationTitle } from "./nexus/engine";
import { classifyComplaint, OpenAIHttpError } from "./openai";
import type { Env, HistoricalRecoveryMessage, MonitoringTerm } from "./types";

const model = TEXT_MODEL;
const historicalPriceVersion = "obs027b-" + PRICE_VERSION;
const zeroPressure = {mentions1h:0, mentions2h:0, mentions6h:0, uniqueAuthors1h:0, uniqueAuthors2h:0,
  uniqueAuthors6h:0, sources6h:0, baselineDailyAverage:0};
const reserveMicros = 6_000;
const reserveCapCents = 2_000;
const maxAttempts = 3;
const leaseDuration = 10 * 60_000;

interface RecordRow {
  attempts: number;
  position: number;
  source_mode: "historical" | "radar";
  content_hash: string;
  title: string | null;
  content: string;
  channel: string;
  canonical_url: string | null;
  base_url: string | null;
  provider: string | null;
  municipality: string | null;
  territory: string | null;
}

function publicArticle(row: RecordRow) {
  try {
    const url = new URL(row.canonical_url ?? "");
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return false;
    if (row.channel === "instagram") {
      return (row.provider === "scrapfly" || (row.source_mode === "radar" && row.provider === "openai")) && /^(www\.)?instagram\.com$/u.test(url.hostname) &&
        /^\/(?:p|reels?|tv)\/[\w-]+\/?$/u.test(url.pathname);
    }
    if (row.source_mode === "radar" && row.provider === "openai" && row.channel === "web") {
      return url.pathname.length > 8;
    }
    if (row.source_mode === "radar" && row.provider === "rss") {
      const source = new URL(row.base_url ?? "");
      return row.provider === "rss" && url.hostname === source.hostname && url.pathname.length > 8;
    }
    if (row.channel !== "web" || row.provider !== "direct") return false;
    const source = new URL(row.base_url ?? "");
    return url.pathname.length > 8 && url.hostname.replace(/^www\./u,"") === source.hostname.replace(/^www\./u,"");
  } catch { return false; }
}

function boundedText(text: string, bytes: number) {
  const buffer = new Uint8Array(bytes);
  const { written } = new TextEncoder().encodeInto(text, buffer);
  return new TextDecoder().decode(buffer.subarray(0, written));
}

function excerpt(row: RecordRow, terms: MonitoringTerm[]) {
  // Portal bodies come from the article extractor, which excludes navigation and related articles.
  const source = minimizePublicMessage([row.title ?? "", row.content].join("\n").normalize("NFC"))
    .replace(/(?<!\w)@[\w.]{2,30}/gu, "[perfil omitido]");
  const matched = matchMonitoringTerms(source, row.channel, terms);
  if (!matched?.length) return "";
  const prefix = boundedText(source, 2100);
  if (matchMonitoringTerms(prefix, row.channel, terms)?.length) return prefix;
  const folded = normalizeText(source);
  const anchor = Math.min(...matched.map(term => folded.indexOf(normalizeText(term))).filter(index => index >= 0));
  if (!Number.isFinite(anchor)) return "";
  const lead = boundedText(source, 640);
  const start = Math.max(lead.length, anchor - 180);
  const selected = lead + "\n[…]\n" + source.slice(start);
  return boundedText(selected, 2100);
}

export function recoveryEnabled(env: Env) {
  return env.APP_ENV === "production" && meteredEnvironment(env) && env.HISTORICAL_RECOVERY_ENABLED === "true";
}

export async function recoveryOverview(env: Env, tenant: string) {
  const [program, counts, attempts, exposure] = await Promise.all([
    env.DB.prepare("SELECT phase FROM historical_recovery_program WHERE tenant_id=?").bind(tenant).first<{phase:string}>(),
    env.DB.prepare("SELECT state,outcome,count(*) AS total FROM historical_recovery_items WHERE tenant_id=? AND source_mode='historical' GROUP BY state,outcome ORDER BY state,outcome")
      .bind(tenant).all<{state:string;outcome:string|null;total:number}>(),
    env.DB.prepare(`SELECT count(*) AS total, count(*) FILTER(WHERE estimated_micro_usd IS NOT NULL) AS measured,
      sum(estimated_micro_usd) AS estimate, sum(input_tokens) AS input, sum(output_tokens) AS output
      FROM historical_recovery_attempts a WHERE tenant_id=? AND EXISTS(
        SELECT 1 FROM historical_recovery_items i WHERE i.tenant_id=a.tenant_id AND i.mention_id=a.mention_id AND i.source_mode='historical')
      `).bind(tenant).first(),
    env.DB.prepare("SELECT cents FROM historical_recovery_exposure").first<{cents:number}>(),
  ]);
  return {phase:program?.phase??null,enabled:recoveryEnabled(env),counts:counts.results,attempts,
    recoveryCap:reserveCapCents,exposure:exposure?.cents??0};
}

export async function enqueueHistoricalRecovery(env: Env, tenant?: string, now = Date.now()) {
  if (!recoveryEnabled(env)) return {sent:0};
  // Never replay a delivery whose provider outcome cannot be confirmed.
  await env.DB.batch([
    env.DB.prepare(`UPDATE historical_recovery_attempts SET outcome='outcome_unknown',finished_ms=?1 WHERE outcome='started'
      AND EXISTS(SELECT 1 FROM historical_recovery_items i WHERE i.tenant_id=historical_recovery_attempts.tenant_id
        AND i.mention_id=historical_recovery_attempts.mention_id AND i.state='processing' AND i.lease_ms<=?1)`).bind(now),
    env.DB.prepare(`UPDATE historical_recovery_items SET state='failed',outcome='outcome_unknown',lease_token=NULL,lease_ms=NULL
      WHERE state='processing' AND lease_ms<=?`).bind(now),
  ]);
  const radar=radarExecutionAllowed(env);
  if(radar) await env.DB.prepare(`WITH incoming AS (
    SELECT m.tenant_id,m.id,m.content_hash,row_number() OVER(PARTITION BY m.tenant_id ORDER BY m.captured_at,m.id) AS n
    FROM mentions m JOIN sources s ON s.tenant_id=m.tenant_id AND s.id=m.source_id AND s.deleted_at IS NULL
    WHERE (EXISTS(SELECT 1 FROM radar_source_policy p WHERE p.tenant_id=m.tenant_id AND p.source_id=m.source_id AND p.enabled=1 AND s.provider='rss')
      OR EXISTS(SELECT 1 FROM managed_capture_evidence c WHERE c.tenant_id=m.tenant_id AND c.mention_id=m.id AND c.source_id=m.source_id))
    AND m.classification_status='pending' AND m.status<>'dismissed' AND (? IS NULL OR m.tenant_id=?)
      AND NOT EXISTS(SELECT 1 FROM historical_recovery_items i WHERE i.tenant_id=m.tenant_id AND i.mention_id=m.id)
    ORDER BY m.captured_at,m.id LIMIT 50)
    INSERT INTO historical_recovery_items(tenant_id,mention_id,position,content_hash,source_mode)
    SELECT i.tenant_id,i.id,i.n+COALESCE((SELECT max(position) FROM historical_recovery_items p WHERE p.tenant_id=i.tenant_id),0),i.content_hash,'radar'
    FROM incoming i WHERE 1 ON CONFLICT(tenant_id,mention_id) DO NOTHING`).bind(tenant??null,tenant??null).run();
  const eligible = await env.DB.prepare(`SELECT i.tenant_id,i.mention_id FROM historical_recovery_items i
    LEFT JOIN historical_recovery_program p ON p.tenant_id=i.tenant_id
    JOIN tenants t ON t.id=i.tenant_id AND t.status='active'
    CROSS JOIN historical_recovery_exposure e CROSS JOIN finops_monthly_balance b CROSS JOIN finops_active_ptax q
    WHERE (?1 IS NULL OR i.tenant_id=?1) AND i.retry_ms<=?2 AND
      (i.state='pending' OR (i.state='dispatched' AND i.lease_ms<=?2))
      AND ((i.source_mode='historical' AND (p.phase='running' OR (p.phase='pilot' AND i.position<=10)))
        OR (i.source_mode='radar' AND ?5=1))
      AND i.attempts<3
      AND (i.source_mode='radar' OR e.cents+(?3*q.cents_per_usd+999999)/1000000<=?4)
      AND (b.used_cents+(?3*q.cents_per_usd+999999)/1000000)*100<=b.cap_cents*90
    ORDER BY (i.source_mode='radar') DESC,i.position,i.tenant_id LIMIT 50`).bind(tenant??null,now,reserveMicros,reserveCapCents,Number(radar))
    .all<{tenant_id:string;mention_id:string}>();
  let sent=0;
  for(const item of eligible.results){
    const token=crypto.randomUUID();
    const mark=await env.DB.prepare(`UPDATE historical_recovery_items SET state='dispatched',lease_token=?,lease_ms=?
      WHERE tenant_id=? AND mention_id=? AND retry_ms<=?
      AND (state='pending' OR (state='dispatched' AND lease_ms<=?))`)
      .bind(token,now+leaseDuration,item.tenant_id,item.mention_id,now,now).run();
    if (mark.meta.changes!==1) continue;
    try {
      await env.COLLECTION_QUEUE.send({kind:"historical_recovery",tenantId:item.tenant_id,mentionId:item.mention_id,token});
      sent++;
    } catch {
      await env.DB.prepare(`UPDATE historical_recovery_items SET state='pending',lease_token=NULL,lease_ms=NULL,retry_ms=?
        WHERE tenant_id=? AND mention_id=? AND state='dispatched' AND lease_token=?`)
        .bind(now+60_000,item.tenant_id,item.mention_id,token).run();
    }
  }
  return {sent};
}

function typeOfFailure(error: unknown) {
  if (error instanceof OpenAIHttpError) return {outcome:error.category,status:error.providerStatus,retry:error.retryable,delay:error.retryAfterMs};
  const retry = error instanceof TypeError || (error instanceof Error && ["AbortError","TimeoutError"].includes(error.name));
  return {outcome:retry?"network_unknown":error instanceof HttpError && error.code==="finops_dispatch_denied"
    ? "dispatch_denied" : "invalid_output",status:null,retry:false,delay:null};
}

export async function processHistoricalRecovery(env:Env, job:HistoricalRecoveryMessage) {
  if (!recoveryEnabled(env)) return;
  const {tenantId:tenant,mentionId:mention,token}=job;
  const started=Date.now();
  const row=await env.DB.prepare(`SELECT i.attempts,i.position,i.content_hash,i.source_mode,m.title,m.content,m.canonical_url,
    m.channel,m.municipality,m.territory,s.base_url,s.provider FROM historical_recovery_items i
    LEFT JOIN historical_recovery_program p ON p.tenant_id=i.tenant_id
    JOIN mentions m ON m.id=i.mention_id AND m.tenant_id=i.tenant_id AND m.content_hash=i.content_hash
    LEFT JOIN sources s ON s.id=m.source_id AND s.tenant_id=m.tenant_id AND s.deleted_at IS NULL
    WHERE i.tenant_id=? AND i.mention_id=? AND i.state='dispatched' AND i.lease_token=? AND i.lease_ms>?
      AND ((i.source_mode='historical' AND m.classification_status='failed'
          AND (p.phase='running' OR (p.phase='pilot' AND i.position<=10)))
        OR (i.source_mode='radar' AND ?=1 AND m.classification_status='pending'
          AND (EXISTS(SELECT 1 FROM radar_source_policy r WHERE r.tenant_id=m.tenant_id AND r.source_id=m.source_id AND r.enabled=1)
            OR EXISTS(SELECT 1 FROM managed_capture_evidence c WHERE c.tenant_id=m.tenant_id AND c.mention_id=m.id AND c.source_id=m.source_id))))
      AND i.attempts<3 AND m.status<>'dismissed' AND m.human_reviewed_by IS NULL`)
    .bind(tenant,mention,token,started,Number(radarExecutionAllowed(env))).first<RecordRow>();
  if (!row) return;
  const terms=await env.DB.prepare(`SELECT * FROM monitoring_terms WHERE tenant_id=? AND status='active'
    AND (municipality IS NULL OR municipality=?) AND (territory IS NULL OR territory=?)`)
    .bind(tenant,row.municipality,row.territory).all<MonitoringTerm>();
  const evidence=publicArticle(row) ? excerpt(row, terms.results) : "";
  if (evidence.trim().length<100 || !matchMonitoringTerms(evidence,row.channel,terms.results)?.length) {
    await env.DB.prepare(`UPDATE historical_recovery_items SET state='ineligible',outcome='public_origin_or_terms',lease_token=NULL,lease_ms=NULL
      WHERE tenant_id=? AND mention_id=? AND state='dispatched' AND lease_token=?`).bind(tenant,mention,token).run();
    return;
  }
  if (row.source_mode === "historical" && row.channel === "web" && row.title &&
      hasWeakPublicationTitle(row.title, row.canonical_url)) {
    await env.DB.prepare(`UPDATE historical_recovery_items SET state='review',outcome='source_text_unverified',lease_token=NULL,lease_ms=NULL
      WHERE tenant_id=? AND mention_id=? AND state='dispatched' AND lease_token=?`).bind(tenant,mention,token).run();
    return;
  }
  const municipalities = await listMunicipalities(env);
  const lead=evidence;
  const comparableLead=" "+normalizeComparable(lead).replace(/[^a-z0-9 ]/gu," ")+" ";
  const cityNamed=municipalities.some(item=>item.name.length>=5 &&
    comparableLead.includes(" "+normalizeComparable(item.name)+" "));
  if (!cityNamed && !hasPiauiEvidence(lead,municipalities.map(item=>item.name))) {
    await env.DB.prepare(`UPDATE historical_recovery_items SET state='review',outcome='territory_unconfirmed',lease_token=NULL,lease_ms=NULL
      WHERE tenant_id=? AND mention_id=? AND state='dispatched' AND lease_token=?`).bind(tenant,mention,token).run();
    return;
  }
  let providerEnv: Env;
  try {
    providerEnv=await resolveAIEnv(env,tenant);
    if (!providerEnv.OPENAI_API_KEY) throw new Error("credential_absent");
  } catch {
    await pause(env,tenant);
    return;
  }
  const attempt=row.attempts+1, requestId="obs027b-"+mention+"-"+attempt;
  const booked=await env.DB.batch([
    env.DB.prepare(`INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
      SELECT i.tenant_id,'openai',?1,?2,q.cents_per_usd,'PTAX:'||q.quote_day,?3 FROM historical_recovery_items i
      LEFT JOIN historical_recovery_program p ON p.tenant_id=i.tenant_id
      JOIN mentions m ON m.id=i.mention_id AND m.tenant_id=i.tenant_id AND m.content_hash=i.content_hash
      CROSS JOIN historical_recovery_exposure e CROSS JOIN finops_monthly_balance b CROSS JOIN finops_active_ptax q
      WHERE i.tenant_id=?4 AND i.mention_id=?5 AND i.state='dispatched' AND i.lease_token=?6 AND i.attempts=?7
        AND i.lease_ms>?8 AND m.human_reviewed_by IS NULL AND m.status<>'dismissed'
        AND ((i.source_mode='historical' AND m.classification_status='failed'
          AND (p.phase='running' OR (p.phase='pilot' AND i.position<=10)))
          OR (i.source_mode='radar' AND ?10=1 AND m.classification_status='pending'
            AND (EXISTS(SELECT 1 FROM radar_source_policy r WHERE r.tenant_id=m.tenant_id AND r.source_id=m.source_id AND r.enabled=1)
            OR EXISTS(SELECT 1 FROM managed_capture_evidence c WHERE c.tenant_id=m.tenant_id AND c.mention_id=m.id AND c.source_id=m.source_id))))
        AND (i.source_mode='radar' OR e.cents+(?2*q.cents_per_usd+999999)/1000000<=?9)
        AND (b.used_cents+(?2*q.cents_per_usd+999999)/1000000)*100<=b.cap_cents*90
      ON CONFLICT(tenant_id,service,request_id) DO NOTHING`).bind(requestId,reserveMicros,row.source_mode === "historical" ? historicalPriceVersion : PRICE_VERSION,
        tenant,mention,token,row.attempts,started,reserveCapCents,Number(radarExecutionAllowed(env))),
    env.DB.prepare(`UPDATE historical_recovery_items SET state='processing',attempts=?,lease_ms=?
      WHERE tenant_id=? AND mention_id=? AND lease_token=? AND state='dispatched' AND changes()=1`)
      .bind(attempt,started+leaseDuration,tenant,mention,token),
    env.DB.prepare(`INSERT INTO historical_recovery_attempts(tenant_id,mention_id,attempt,request_id,model,outcome)
      SELECT tenant_id,mention_id,attempts,?,?,'started' FROM historical_recovery_items
      WHERE tenant_id=? AND mention_id=? AND lease_token=? AND state='processing' AND changes()=1`)
      .bind(requestId,model.id,tenant,mention,token),
  ]);
  if (booked[2].meta.changes!==1) return;
  let outcome="invalid_output", providerStatus:number|null=null, retry=false, input:number|null=null, output:number|null=null;
  let disposition="failed", providerDelay=0;
  const writes:D1PreparedStatement[]=[];
  try {
    await claimMeteredDispatch(env,tenant,"openai",requestId);
    const reply=await classifyComplaint({...providerEnv,OPENAI_MODEL:model.id},await createSafetyIdentifier(tenant,null),
      evidence,{requestId,maxOutputTokens:350});
    providerStatus=200;
    input=Number.isSafeInteger(reply.usage?.input_tokens)?reply.usage!.input_tokens!:null;
    output=Number.isSafeInteger(reply.usage?.output_tokens)?reply.usage!.output_tokens!:null;
    const text=normalizeComparable(evidence);
    const quotes=Array.isArray(reply.data.evidence)?reply.data.evidence.filter(quote=>
      typeof quote==="string" && quote.trim().length>=12 && quote.length<=260 && text.includes(normalizeComparable(quote))):[];
    const classified=applyClassificationPolicy({...reply.data,evidence:quotes},zeroPressure);
    const unsupported = classified.relevant && quotes.length === 0;
    const city = classified.relevant && !unsupported && !row.municipality && !classified.riskFlags.includes("multiple_municipalities")
      ? corroboratedMunicipality(municipalities, classified.municipality, row.title, lead, quotes)
      : undefined;
    const statewide = classified.relevant && !row.municipality && !classified.municipality &&
      corroboratedPiauiScope(classified.territory, row.title, lead);
    const previousStatus = row.source_mode === "radar" ? "pending" : "failed";
    disposition = unsupported ? "review" : "completed";
    outcome = unsupported ? "evidence_unverified" : "classified";
    writes.push(env.DB.prepare(`INSERT INTO ai_runs(id,tenant_id,task,model,prompt_version,input_reference,output_json,status,input_tokens,output_tokens,latency_ms)
      VALUES(?,?,?,?,?,?,?, 'completed',?,?,?)`).bind(crypto.randomUUID(),tenant,
      row.source_mode==="radar"?"classify_radar":"classify_historical",model.id,
      CLASSIFICATION_POLICY_VERSION,mention,JSON.stringify(classified),input,output,Date.now()-started));
    if (!unsupported) writes.push(env.DB.prepare(`UPDATE mentions SET classification_status='completed',
      category=?,category_code=?,
      municipality=CASE WHEN municipality IS NULL AND municipality_code IS NULL THEN ? ELSE municipality END,
      municipality_code=CASE WHEN municipality IS NULL AND municipality_code IS NULL THEN ? ELSE municipality_code END,
      municipality_key=CASE WHEN municipality IS NULL AND municipality_code IS NULL THEN COALESCE(?,municipality_key) ELSE municipality_key END,
      territory=CASE WHEN municipality IS NULL AND municipality_code IS NULL THEN COALESCE(territory, ?) ELSE territory END,
      classification_kind=?,classification_evidence_json=?,risk_flags_json=?,
      classification_policy_version=?,sentiment=?,relevance_score=?,severity=?,confidence=?,classified_at=CURRENT_TIMESTAMP,classification_error=NULL,
      status=CASE WHEN ?=0 AND status='new' THEN 'dismissed' ELSE status END
      WHERE tenant_id=? AND id=? AND content_hash=? AND classification_status=? AND human_reviewed_by IS NULL AND human_reviewed_at IS NULL AND status<>'dismissed'`)
      .bind(classified.category,classified.categoryCode,city?.name??null,city?.ibgeCode??null,
        city ? municipalityKey(city) : null,statewide ? "Piauí" : null,classified.kind,JSON.stringify(quotes),JSON.stringify(classified.riskFlags),
        CLASSIFICATION_POLICY_VERSION,classified.sentiment,classified.relevant?classified.confidence:0,classified.severity,
        classified.confidence,Number(classified.relevant),tenant,mention,row.content_hash,previousStatus));
  } catch (error) {
    const failure=typeOfFailure(error);
    outcome=failure.outcome; providerStatus=failure.status??providerStatus; retry=failure.retry; providerDelay=failure.delay??0;
  }
  const sleep=Math.max(providerDelay,Math.min(30*60_000,120_000*2**(attempt-1)))+Math.floor(Math.random()*30_000);
  if(retry && attempt<maxAttempts) disposition="pending";
  const estimate=input===null||output===null?null:Math.ceil(input*model.inputUsdPerMillion+output*model.outputUsdPerMillion);
  const finished=Date.now();
  await env.DB.batch([
    ...writes,
    env.DB.prepare(`UPDATE historical_recovery_items SET state=CASE WHEN ?='completed' AND changes()<>1 THEN 'review' ELSE ? END,
      outcome=?,retry_ms=?,lease_token=NULL,lease_ms=NULL WHERE tenant_id=? AND mention_id=? AND state='processing' AND lease_token=?`)
      .bind(disposition,disposition,outcome,finished+sleep,tenant,mention,token),
    env.DB.prepare(`UPDATE historical_recovery_attempts SET outcome=?,provider_status=?,latency_ms=?,input_tokens=?,output_tokens=?,
      estimated_micro_usd=?,finished_ms=? WHERE tenant_id=? AND mention_id=? AND attempt=?`)
      .bind(outcome,providerStatus,finished-started,input,output,estimate,finished,tenant,mention,attempt),
    env.DB.prepare(`UPDATE finops_obligations SET state='uncertain',
      cents=MAX(cents,COALESCE((SELECT (?*cents_per_usd+999999)/1000000 FROM finops_meter_entries WHERE tenant_id=? AND request_id=?),0)),
      evidence=?,recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE tenant_id=? AND state='reserved' AND id=(SELECT 'meter:'||id FROM finops_meter_entries WHERE tenant_id=? AND request_id=?)`)
      .bind(estimate,tenant,requestId,estimate===null?"historical_cost_unknown":"historical_estimate_usd_micros:"+estimate,tenant,tenant,requestId),
  ]);
  if(["authentication","quota"].includes(outcome)) await pause(env,tenant);
}

async function pause(env:Env,tenant:string){
  await env.DB.prepare("UPDATE historical_recovery_program SET phase='paused' WHERE tenant_id=? AND phase<>'paused'").bind(tenant).run();
}
