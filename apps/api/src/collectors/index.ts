import { assertManagedWeb, isManagedWeb } from "../managed-web";
import { beginManagedInstagram, isManagedInstagram } from "../managed-instagram";
import { HttpError } from "../http";
import { collectRadar } from "../radar/collector";
import { loadInstagramScrapflyCredentials, loadSourceCredentials } from "../credentials";
import type { CollectionResult, CollectionSource, Env, MonitoringTerm } from "../types";
import { sha256, parseConfig } from "./common";
import { collectScrapflySearch } from './scrapfly-search';
import { collectGoogle } from "./google";
import { collectMeta } from "./meta";
import { collectRss } from "./rss";
import { collectScrapfly } from "./scrapfly";
import { collectInstagram } from './instagram';
import { collectOpenAISearch } from './openai-search';
import { collectDirectWeb } from './direct-web';

async function loadSource(env: Env, tenantId: string, sourceId: string): Promise<CollectionSource> {
  const source = await env.DB.prepare(
    `SELECT id, tenant_id, type, provider, name, base_url, municipality, territory, config_json
     FROM sources WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL AND status IN ('active', 'error')`,
  )
    .bind(sourceId, tenantId)
    .first<CollectionSource>();
  if (!source) throw new Error("Fonte ativa não encontrada");
  return source;
}

async function loadTerms(env: Env, tenantId: string): Promise<MonitoringTerm[]> {
  const result = await env.DB.prepare(
    `SELECT id, term, action, match_type, channels_json, municipality, territory, priority, status
     FROM monitoring_terms WHERE tenant_id = ? AND status = 'active' ORDER BY priority, term`,
  )
    .bind(tenantId)
    .all<MonitoringTerm>();
  return result.results;
}

async function collect(
  env: Env,
  source: CollectionSource,
  terms: MonitoringTerm[],
  runId: string,
): Promise<CollectionResult> {
  if (source.provider === 'openai') return collectOpenAISearch(env, source, terms, runId);
  if (source.provider === 'direct') return collectDirectWeb(env, source, terms, runId);
  if (source.provider === "rss") return collectRss(source, terms);
  if (source.provider === "native") {
    throw new Error("O adaptador interno ainda não está implementado.");
  }
  if (source.provider === "scrapfly" && source.type === "instagram") {
    const credentials = await loadInstagramScrapflyCredentials(env, source.tenant_id, source.id);
    return collectInstagram(env, source, terms, credentials, runId);
  }
  const credentials = await loadSourceCredentials(env, source.tenant_id, source.id);
  if (source.provider === "google") return collectGoogle(source, terms, credentials);
  if (source.provider === "scrapfly" && parseConfig(source.config_json).mode === 'google_search') return collectScrapflySearch(env, source, terms, credentials, runId);
  if (source.provider === "scrapfly") return collectScrapfly(source, terms, credentials, runId);
  if (source.provider === "meta") return collectMeta(source, terms, credentials);
  throw new Error(`Provedor não suportado: ${String(source.provider)}`);
}

async function persistItems(
  env: Env,
  source: CollectionSource,
  result: CollectionResult,
  job?: { id: string; token: string },
): Promise<{ created: number; createdIds: string[] }> {
  let created = 0;
  const createdIds: string[] = [];
  for (const item of result.items) {
    const hash = await sha256(`${item.canonicalUrl}\n${item.content}`);
    const mentionId = crypto.randomUUID();
    const statements = [env.DB.prepare(
      `INSERT OR IGNORE INTO mentions
       (id, tenant_id, source_id, external_id, canonical_url, author_name, author_handle,
        published_at, title, content, content_hash, channel, municipality, territory, matched_terms_json)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM sources WHERE id=? AND tenant_id=? AND deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM mentions WHERE tenant_id=? AND canonical_url=?)
       ${source.provider==='openai'?"AND NOT EXISTS (SELECT 1 FROM web_discoveries WHERE tenant_id=? AND canonical_url=? AND status='dismissed')":""}
       ${job ? "AND EXISTS (SELECT 1 FROM work_jobs WHERE id = ? AND lease_token = ? AND state = 'processing')" : ""}`,
    )
      .bind(
        mentionId,
        source.tenant_id,
        source.id,
        item.externalId,
        item.canonicalUrl,
        item.authorName ?? null,
        item.authorHandle ?? null,
        item.publishedAt ?? null,
        item.title,
        item.content,
        hash,
        item.channel,
        item.municipality ?? source.municipality,
        item.territory ?? source.territory,
        JSON.stringify(item.matchedTerms),
        source.id,source.tenant_id,
        source.tenant_id,item.canonicalUrl,
        ...(source.provider==='openai'?[source.tenant_id,item.canonicalUrl]:[]),
        ...(job ? [job.id, job.token] : []),
      ), env.DB.prepare(
        `INSERT OR IGNORE INTO work_jobs (id, tenant_id, kind, mention_id, trigger_type)
         SELECT 'classify:' || id, tenant_id, 'classify_mention', id, 'scheduled' FROM mentions WHERE id = ? AND tenant_id = ?`,
      ).bind(mentionId, source.tenant_id)];
    if (job && (isManagedWeb(job.id) || isManagedInstagram(job.id))) statements.push(env.DB.prepare(`INSERT OR IGNORE INTO managed_capture_evidence(mention_id,tenant_id,source_id,job_id)
      SELECT id,tenant_id,source_id,? FROM mentions WHERE id=? AND tenant_id=?`).bind(job.id,mentionId,source.tenant_id));
    if (job) statements.push(env.DB.prepare(
      `UPDATE work_jobs SET created = created + (SELECT COUNT(*) FROM mentions WHERE id = ?), updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND lease_token = ? AND state = 'processing'`,
    ).bind(mentionId, job.id, job.token));
    const [insert] = await env.DB.batch(statements);
    const changes = Number(insert.meta.changes ?? 0);
    created += changes;
    if (changes > 0) createdIds.push(mentionId);
  }
  return { created, createdIds };
}

export async function collectSource(
  env: Env,
  tenantId: string,
  sourceId: string,
  runId: string,
  job?: { id: string; token: string },
): Promise<{ found: number; created: number; createdIds: string[]; pending?: number }> {
  const started = Date.now();
  const source = await loadSource(env, tenantId, sourceId);
  const terms = await loadTerms(env, tenantId);
  const radar = job?.id.startsWith("radar:") === true;
  const managedInstagram = isManagedInstagram(job?.id);
  if (managedInstagram && (source.type !== "instagram" || source.provider !== "scrapfly")) throw new Error("Fonte Instagram inválida.");
  const managedWeb = isManagedWeb(job?.id);
  if (managedWeb) {
    await assertManagedWeb(env,tenantId);
    if (!["direct","openai"].includes(source.provider)) throw new Error("Fonte web inválida.");
  }
  const result = radar ? await collectRadar(env,source,terms,job!.id) : managedInstagram
    ? await collectInstagram(env, source, terms, await loadInstagramScrapflyCredentials(env,tenantId,sourceId), runId,
        undefined, { recovery: job!.id.startsWith("instagram-managed:recovery:"), beforeSend: () => beginManagedInstagram(env,tenantId,sourceId,job!.id) })
    : managedWeb ? source.provider === "openai" ? await collectOpenAISearch(env,source,terms,runId,true)
      : await collectDirectWeb(env,source,terms,runId,true)
    : await collect(env, source, terms, runId);
  if (job) {
    const owner = await env.DB.prepare("SELECT id FROM work_jobs WHERE id = ? AND lease_token = ? AND state = 'processing'").bind(job.id, job.token).first();
    if (!owner) throw new Error("Trabalho assumido por outro processamento.");
  }
  const persisted = await persistItems(env, radar ? { ...source, municipality:null, territory:null } : source, result, job);
  if (source.provider === 'direct' || source.provider === 'openai') await env.DB.prepare(`UPDATE web_backlog SET state='processed',item_json=NULL,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=? AND source_id=? AND state='ready' AND EXISTS(SELECT 1 FROM mentions m WHERE m.tenant_id=web_backlog.tenant_id AND m.canonical_url=web_backlog.url)`)
    .bind(tenantId,sourceId).run();
  if(source.provider==='openai'&&parseConfig(source.config_json).automatic===true) await env.DB.batch([
    env.DB.prepare(`UPDATE web_discoveries SET status='accepted',reviewed_at=CURRENT_TIMESTAMP,
      mention_id=(SELECT m.id FROM mentions m WHERE m.tenant_id=web_discoveries.tenant_id AND m.canonical_url=web_discoveries.canonical_url LIMIT 1)
      WHERE tenant_id=? AND source_id=? AND status='pending' AND EXISTS(SELECT 1 FROM mentions m WHERE m.tenant_id=web_discoveries.tenant_id AND m.canonical_url=web_discoveries.canonical_url)`)
      .bind(tenantId,sourceId),
    env.DB.prepare(`INSERT OR IGNORE INTO audit_logs(id,tenant_id,action,entity_type,entity_id,metadata_json)
      SELECT 'discovery-auto:'||id,tenant_id,'discovery.auto_accepted','web_discovery',id,?
      FROM web_discoveries WHERE tenant_id=? AND source_id=? AND status='accepted' AND reviewed_by IS NULL`)
      .bind(JSON.stringify({method:parseConfig(source.config_json).target==='instagram'?'original_instagram_caption_and_terms':'original_article_and_terms'}),tenantId,sourceId),
  ]);
  if ((source.type === 'instagram' && source.provider === 'scrapfly') || (source.provider==='openai' && parseConfig(source.config_json).target==='instagram')) {
    await env.DB.prepare(`UPDATE instagram_backlog SET state = 'processed', item_json = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = ? AND source_id = ? AND state = 'ready' AND EXISTS
      (SELECT 1 FROM mentions m WHERE m.tenant_id = instagram_backlog.tenant_id AND m.source_id = instagram_backlog.source_id AND m.external_id = instagram_backlog.external_id)`)
      .bind(tenantId, sourceId).run();
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO collection_usage
       (id, tenant_id, run_id, source_id, provider, request_count, provider_credits,
        items_found, items_created, duration_ms, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(), tenantId, runId, sourceId, source.provider, result.metadata?.usageRecorded ? 0 : result.requestCount,
      result.metadata?.usageRecorded ? 0 : result.providerCredits, result.items.length, persisted.created, Date.now() - started,
      JSON.stringify(result.metadata ?? {}),
    ),
    env.DB.prepare(
      `UPDATE sources SET last_collected_at = CURRENT_TIMESTAMP, status=CASE WHEN status='error' THEN 'active' ELSE status END, last_error = ?,
       updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`,
    ).bind(Array.isArray(result.metadata?.warnings) && result.metadata.warnings.length ? result.metadata.warnings.join(' ').slice(0, 1000) : null, sourceId, tenantId),
  ]);
  if (managedInstagram && !result.metadata?.extracted && !result.metadata?.known) {
    throw new HttpError(502,"Nenhuma legenda disponível para aplicar os termos.", "instagram_caption_unavailable");
  }
  if (radar) {
    const attempt = Number(result.metadata?.radarAttemptMs);
    await env.DB.prepare(`UPDATE radar_source_policy SET last_success_ms=?,failures=0,blocked_until_ms=NULL
      WHERE tenant_id=? AND source_id=? AND last_attempt_ms=?`).bind(attempt,tenantId,sourceId,attempt).run();
  }
  if (job) await env.DB.prepare(`UPDATE work_jobs SET found = ${['direct','openai'].includes(source.provider)?'found + ':''}?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND lease_token = ?`).bind(result.items.length, job.id, job.token).run();
  return { found: result.items.length, created: persisted.created, createdIds: persisted.createdIds, pending:(!managedWeb&&['direct','openai'].includes(source.provider))?Number(result.metadata?.pending??0):0 };
}
