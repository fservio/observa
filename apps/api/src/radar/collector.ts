import type { CollectionResult, CollectionSource, Env, MonitoringTerm } from "../types";
import { HttpError } from "../http";
import { parseRssFeed } from "../collectors/rss";
import { callGateway, RadarGatewayError, radarExecutionAllowed } from "./gateway";
import { normalizeSignal, type Source } from "./engine";
import { applyBackoff, finalize, startReservation } from "./ledger";

export async function collectRadar(env: Env, source: CollectionSource, terms: MonitoringTerm[], job: string): Promise<CollectionResult> {
  if (!radarExecutionAllowed(env)) throw new HttpError(503, "Coleta Radar pausada.");
  const policy = await env.DB.prepare(`SELECT p.approved_host,p.municipality_code,p.base_minutes
    FROM radar_source_policy p JOIN radar_reservations r ON r.tenant_id=p.tenant_id AND r.source_id=p.source_id
      AND r.domain=p.approved_host
    JOIN tenants t ON t.id=p.tenant_id AND t.status='active'
    WHERE r.job_id=? AND p.tenant_id=? AND p.source_id=? AND p.enabled=1
      AND (p.blocked_until_ms IS NULL OR p.blocked_until_ms<=?)`)
    .bind(job,source.tenant_id,source.id,Date.now()).first<{ approved_host: string; municipality_code: string; base_minutes: number }>();
  if (!policy || !source.base_url || source.provider !== "rss" || source.type !== "rss") {
    throw new HttpError(409, "Fonte Radar sem aprovação vigente.");
  }
  await startReservation(env, source.tenant_id, job);
  const started = Date.now();
  await env.DB.prepare("UPDATE radar_source_policy SET last_attempt_ms=? WHERE tenant_id=? AND source_id=?")
    .bind(started,source.tenant_id,source.id).run();
  let output: Record<string, unknown>;
  try {
    output = await callGateway(env, "rss", { url: source.base_url, host: policy.approved_host, requestId: job },source.tenant_id);
  } catch (error) {
    await finalize(env,source.tenant_id,job,null);
    const until = error instanceof RadarGatewayError ? error.retryAt : null;
    await env.DB.prepare(`UPDATE radar_source_policy SET failures=min(failures+1,1000000),
      blocked_until_ms=max(coalesce(blocked_until_ms,0),coalesce(?,0))
      WHERE tenant_id=? AND source_id=? AND last_attempt_ms=?`).bind(until,source.tenant_id,source.id,started).run();
    if (until && env.APP_ENV !== "production") await applyBackoff(env,policy.approved_host,"verified_rss",until);
    throw error;
  }
  await finalize(env,source.tenant_id,job,output.chargedMicros);
  if (typeof output.xml !== "string" || new TextEncoder().encode(output.xml).length > 90_000 || !/<(?:rss|feed|rdf:RDF)(?:\s|>)/iu.test(output.xml.slice(0,4096))) {
    await env.DB.prepare(`UPDATE radar_source_policy SET failures=min(failures+1,1000000)
      WHERE tenant_id=? AND source_id=? AND last_attempt_ms=?`).bind(source.tenant_id,source.id,started).run();
    throw new RadarGatewayError(null);
  }
  const model: Source = { tenantId: source.tenant_id,id: source.id,host: policy.approved_host,municipality: policy.municipality_code,
    approved: true,enabled:true,access:"allowed",priority:3,risk:"normal",baseMinutes:policy.base_minutes,
    lastAttemptMs:started,lastSuccessMs:null,failures:0,blockedUntilMs:null,estimatedMicros:0 };
  const parsed = parseRssFeed(output.xml,{ ...source, municipality:null, territory:null },terms,env.APP_ENV==="production");
  const items = parsed.items.flatMap(item => {
    try {
      const published = item.publishedAt && Date.parse(item.publishedAt) <= started ? item.publishedAt : undefined;
      const signal = normalizeSignal({ tenantId:source.tenant_id,sourceId:source.id,url:item.canonicalUrl,title:item.title,
        text:item.content,publishedAtMs:published ? Date.parse(published) : null,collectedAtMs:started },model,source.tenant_id,started);
      return [{ ...item,canonicalUrl:signal.url,title:signal.title,content:signal.text,publishedAt:published }];
    } catch { return []; }
  });
  return { ...parsed, items, metadata:{ radar:true, radarAttemptMs:started, sourceMunicipalityCode:policy.municipality_code } };
}
