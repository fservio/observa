import { closeManagedWeb, isManagedWeb, managedWebAllowed } from "./managed-web";
import { closeManagedInstagram, isManagedInstagram, managedInstagramAllowed } from "./managed-instagram";
import { radarExecutionAllowed } from "./radar/gateway";
import { collectSource } from "./collectors";
import { classifyStoredMention } from "./classification-service";
import { getAISettings } from "./ai-settings";
import { HttpError } from "./http";
import { ProviderQuotaError } from './collectors/errors';
import type { CollectionMessage, Env } from "./types";

export interface WorkJob {
  id: string; tenant_id: string; kind: "collect_source" | "classify_mention";
  run_id: string | null; source_id: string | null; mention_id: string | null;
  trigger_type: "scheduled" | "manual" | "webhook";
  state: string; attempts: number; total_attempts: number; lease_token: string | null;
}

export async function createCollectionRun(env: Env, tenantId: string, actorId: string | null, trigger: "manual" | "scheduled", sourceId?: string) {
  if (env.COLLECTION_ENABLED !== "true") throw new HttpError(503, "As buscas estão desativadas nesta instalação.", "collection_disabled");
  const managedFilter = env.APP_ENV === "staging" && env.RADAR_ENABLED === "true"
    ? " AND NOT EXISTS (SELECT 1 FROM radar_source_policy p WHERE p.tenant_id=sources.tenant_id AND p.source_id=sources.id AND p.enabled=1)" : "";
  if (sourceId !== undefined) {
    const eligible = await env.DB.prepare(`SELECT id FROM sources WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL AND status IN ('active', 'error') AND provider <> 'native'${managedFilter}`).bind(sourceId, tenantId).first();
    if (!eligible) throw new HttpError(404, 'Fonte não encontrada ou não habilitada para coleta.');
  }
  const filter = managedFilter + (sourceId === undefined ? '' : ' AND id = ?');
  const selection = sourceId === undefined ? [] : [sourceId];
  const runId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO collection_runs (id, tenant_id, trigger_type, requested_by, source_count, status, finished_at)
      SELECT ?, ?, ?, ?, COUNT(*), CASE WHEN COUNT(*) = 0 THEN 'completed' ELSE 'queued' END,
        CASE WHEN COUNT(*) = 0 THEN CURRENT_TIMESTAMP ELSE NULL END
      FROM sources WHERE tenant_id = ? AND deleted_at IS NULL AND status IN ('active', 'error') AND provider <> 'native'${filter}`)
      .bind(runId, tenantId, trigger, actorId, tenantId, ...selection),
    env.DB.prepare(`INSERT INTO work_jobs (id, tenant_id, kind, run_id, source_id, trigger_type)
      SELECT ? || ':' || id, tenant_id, 'collect_source', ?, id, ? FROM sources
      WHERE tenant_id = ? AND deleted_at IS NULL AND status IN ('active', 'error') AND provider <> 'native'${filter}`)
      .bind(runId, runId, trigger, tenantId, ...selection),
  ]);
  const run = await env.DB.prepare("SELECT status, source_count FROM collection_runs WHERE id = ? AND tenant_id = ?")
    .bind(runId, tenantId).first<{ status: string; source_count: number }>();
  const dispatch = await dispatchJobs(env, tenantId, sourceId === undefined ? undefined : runId);
  return { runId, status: run!.status, sourceCount: run!.source_count, dispatch };
}

// Transactional outbox recovery includes pre-existing pending mentions. No provider
// request is repeated merely because publication to the queue failed.
export async function recoverClassificationJobs(env: Env, tenantId: string) {
  if (env.APP_ENV === "production") return;
  await env.DB.prepare(`INSERT OR IGNORE INTO work_jobs (id, tenant_id, kind, mention_id, trigger_type)
    SELECT 'classify:' || id, tenant_id, 'classify_mention', id, 'scheduled' FROM mentions
    WHERE tenant_id = ? AND status <> 'dismissed' AND (classification_status IN ('pending', 'failed') OR
      (classification_status = 'processing' AND (classification_lease_until IS NULL OR datetime(classification_lease_until) < CURRENT_TIMESTAMP)))
      AND NOT EXISTS (SELECT 1 FROM work_jobs j WHERE j.tenant_id = mentions.tenant_id AND j.mention_id = mentions.id) LIMIT 500`).bind(tenantId).run();
}

export async function dispatchJobs(env: Env, tenantId: string, onlyRunId?: string) {
  const radar = radarExecutionAllowed(env);
  const instagram = managedInstagramAllowed(env);
  const web = managedWebAllowed(env);
  if (env.COLLECTION_ENABLED !== "true" && !radar && !instagram && !web) return { sent: 0, deferred: 0 };
  const settings = env.APP_ENV === "production" ? null : await getAISettings(env, tenantId);
  const expired = await env.DB.prepare(`UPDATE work_jobs SET state = 'failed', last_error = 'Processamento interrompido após três tentativas. Reprocessamento manual necessário.',
    lease_token = NULL, lease_until = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = ? AND state = 'processing' AND datetime(lease_until) < CURRENT_TIMESTAMP AND attempts >= 3 RETURNING run_id`).bind(tenantId).all<{ run_id: string | null }>();
  for (const runId of new Set(expired.results.map((job) => job.run_id).filter((id): id is string => Boolean(id)))) await refreshRun(env, runId, tenantId);
  const jobs = await env.DB.prepare(`SELECT * FROM work_jobs WHERE tenant_id = ?
    AND (state = 'pending' OR (state IN ('dispatched', 'processing') AND datetime(lease_until) < CURRENT_TIMESTAMP))
    AND (kind = 'collect_source' OR ? = 1) AND ((id LIKE 'radar:%' AND ? = 1) OR (id LIKE 'instagram-managed:%' AND ? = 1)
      OR (id LIKE 'web-managed:%' AND ? = 1)
      OR (id NOT LIKE 'radar:%' AND id NOT LIKE 'instagram-managed:%' AND id NOT LIKE 'web-managed:%' AND ? = 1))
    AND (? IS NULL OR run_id = ?) ORDER BY created_at, id LIMIT 100`)
    .bind(tenantId, settings?.enabled && settings.configured ? 1 : 0, radar ? 1 : 0, instagram ? 1 : 0, web ? 1 : 0, env.COLLECTION_ENABLED === "true" ? 1 : 0, onlyRunId ?? null, onlyRunId ?? null).all<WorkJob>();
  let sent = 0, deferred = 0;
  for (const job of jobs.results) {
    const token = crypto.randomUUID();
    const claimed = await env.DB.prepare(`UPDATE work_jobs SET state = 'dispatched', lease_token = ?, lease_until = datetime('now', '+5 minutes'), updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND tenant_id = ? AND (state = 'pending' OR (state IN ('dispatched', 'processing') AND datetime(lease_until) < CURRENT_TIMESTAMP)) RETURNING id`)
      .bind(token, job.id, tenantId).first();
    if (!claimed) continue;
    try {
      const body: CollectionMessage = job.kind === "collect_source"
        ? { kind: job.kind, jobId: job.id, tenantId, runId: job.run_id!, sourceId: job.source_id!, triggerType: job.trigger_type }
        : { kind: job.kind, jobId: job.id, tenantId, mentionId: job.mention_id! };
      await env.COLLECTION_QUEUE.send(body);
      sent++;
    } catch {
      await env.DB.prepare(`UPDATE work_jobs SET state = 'pending', lease_token = NULL, lease_until = NULL,
        last_error = 'Envio à fila indisponível; trabalho preservado para nova tentativa.', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND tenant_id = ? AND lease_token = ? AND state = 'dispatched'`).bind(job.id, tenantId, token).run();
      deferred++;
    }
  }
  return { sent, deferred };
}

export async function refreshRun(env: Env, runId: string, tenantId: string) {
  await env.DB.prepare(`UPDATE collection_runs SET
    sources_processed = (SELECT COUNT(*) FROM work_jobs WHERE run_id = ? AND tenant_id = ? AND state IN ('completed', 'failed')),
    mentions_found = (SELECT COALESCE(SUM(found), 0) FROM work_jobs WHERE run_id = ? AND tenant_id = ?),
    mentions_created = (SELECT COALESCE(SUM(created), 0) FROM work_jobs WHERE run_id = ? AND tenant_id = ?),
    error_count = (SELECT COUNT(*) FROM work_jobs WHERE run_id = ? AND tenant_id = ? AND state = 'failed'),
    status = CASE WHEN EXISTS (SELECT 1 FROM work_jobs WHERE run_id = ? AND tenant_id = ? AND state NOT IN ('completed', 'failed')) THEN 'running'
      WHEN EXISTS (SELECT 1 FROM work_jobs WHERE run_id = ? AND tenant_id = ? AND state = 'failed') THEN
        CASE WHEN EXISTS (SELECT 1 FROM work_jobs WHERE run_id = ? AND tenant_id = ? AND state = 'completed') THEN 'partial' ELSE 'failed' END ELSE 'completed' END,
    finished_at = CASE WHEN EXISTS (SELECT 1 FROM work_jobs WHERE run_id = ? AND tenant_id = ? AND state NOT IN ('completed', 'failed')) THEN NULL ELSE COALESCE(finished_at, CURRENT_TIMESTAMP) END
    WHERE id = ? AND tenant_id = ?`).bind(...Array.from({ length: 9 }, () => [runId, tenantId]).flat()).run();
}

export async function executeJob(env: Env, message: CollectionMessage) {
  const managed=message.kind==="collect_source" && ((message.jobId?.startsWith("radar:") && radarExecutionAllowed(env))
    || (isManagedInstagram(message.jobId) && managedInstagramAllowed(env))
    || (isManagedWeb(message.jobId) && managedWebAllowed(env)));
  if (env.COLLECTION_ENABLED !== "true" && !managed) throw new HttpError(503, "As buscas estão desativadas nesta instalação.", "collection_disabled");
  // Import old, already-enqueued messages into the same idempotency ledger.
  const id = message.jobId ?? (message.kind === "collect_source" ? `${message.runId}:${message.sourceId}` : `classify:${message.mentionId}`);
  if (!message.jobId) {
    // Legacy deliveries have no persisted job ID. Import only records with tenant-owned parents.
    if (message.kind === "collect_source") {
      await env.DB.prepare(`INSERT OR IGNORE INTO work_jobs (id, tenant_id, kind, run_id, source_id, trigger_type)
        SELECT ?, s.tenant_id, 'collect_source', r.id, s.id, ?
        FROM sources s JOIN collection_runs r ON r.tenant_id = s.tenant_id AND r.id = ?
        WHERE s.id = ? AND s.tenant_id = ?`).bind(id, message.triggerType, message.runId, message.sourceId, message.tenantId).run();
    } else {
      await env.DB.prepare(`INSERT OR IGNORE INTO work_jobs (id, tenant_id, kind, mention_id, trigger_type)
        SELECT ?, tenant_id, 'classify_mention', id, 'scheduled' FROM mentions WHERE id = ? AND tenant_id = ?`)
        .bind(id, message.mentionId, message.tenantId).run();
    }
  }
  const stored = await env.DB.prepare("SELECT * FROM work_jobs WHERE id = ? AND tenant_id = ?")
    .bind(id, message.tenantId).first<WorkJob>();
  if (!stored || (stored.id.startsWith('radar:') && !radarExecutionAllowed(env))) return;
  if (stored.kind === "collect_source") {
    const removed = await env.DB.prepare("SELECT id FROM sources WHERE id = ? AND tenant_id = ? AND deleted_at IS NOT NULL")
      .bind(stored.source_id, stored.tenant_id).first();
    if (removed) {
      await env.DB.prepare(`UPDATE work_jobs SET state = 'completed', lease_token = NULL, lease_until = NULL,
        last_error = 'Coleta cancelada: fonte excluída.' WHERE id = ? AND tenant_id = ?
        AND state IN ('pending','dispatched','processing')`).bind(stored.id, stored.tenant_id).run();
      if (stored.run_id) await refreshRun(env, stored.run_id, stored.tenant_id);
      return;
    }
  }
  const token = crypto.randomUUID();
  if (stored.kind === 'classify_mention') {
    if (env.APP_ENV === "production") return;
    const settings = await getAISettings(env, message.tenantId);
    if (!settings.enabled || !settings.configured) return;
  }
  const job = await env.DB.prepare(`UPDATE work_jobs SET state = 'processing', attempts = attempts + 1, total_attempts = total_attempts + 1,
      lease_token = ?, lease_until = datetime('now', '+10 minutes'), updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND tenant_id = ? AND (state IN ('pending', 'dispatched') OR (state = 'processing' AND datetime(lease_until) < CURRENT_TIMESTAMP)) RETURNING *`)
    .bind(token, id, message.tenantId).first<WorkJob>();
  if (!job) {
    const previous = await env.DB.prepare("SELECT run_id FROM work_jobs WHERE id = ? AND tenant_id = ? AND state IN ('completed', 'failed')")
      .bind(id, message.tenantId).first<{ run_id: string | null }>();
    if (previous?.run_id) await refreshRun(env, previous.run_id, message.tenantId);
    return;
  }
  await env.DB.prepare(`INSERT INTO work_job_attempts (id, job_id, tenant_id, attempt, outcome) VALUES (?, ?, ?, ?, 'started')`)
    .bind(crypto.randomUUID(), id, job.tenant_id, job.total_attempts).run();
  try {
    let continueCollection=false;
    if (job.kind === "collect_source") {
      const result=await collectSource(env, job.tenant_id, job.source_id!, job.run_id!, { id: job.id, token });
      continueCollection=Boolean(result?.pending);
    } else {
        const reviewed = await env.DB.prepare("SELECT id FROM mentions WHERE id = ? AND tenant_id = ? AND (human_reviewed_by IS NOT NULL OR status = 'dismissed')")
          .bind(job.mention_id!, job.tenant_id).first();
        if (!reviewed) await classifyStoredMention(env, job.tenant_id, job.mention_id!, null);
    }
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_job_attempts (id, job_id, tenant_id, attempt, outcome)
        SELECT ?, id, tenant_id, total_attempts, 'completed' FROM work_jobs WHERE id = ? AND lease_token = ? AND state = 'processing'`)
        .bind(crypto.randomUUID(), id, token),
      env.DB.prepare(`UPDATE work_jobs SET state = ?, attempts=CASE WHEN ?=1 THEN 0 ELSE attempts END, lease_token = NULL, lease_until = NULL, last_error = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND tenant_id = ? AND lease_token = ?`).bind(continueCollection?'pending':'completed',continueCollection?1:0,id, job.tenant_id, token),
    ]);
  } catch (error) {
    const detail = error instanceof ProviderQuotaError
      ? "Cota de créditos do provedor atingida. Confirme seu saldo ou limite antes de reprocessar."
      : error instanceof HttpError && error.code === "instagram_caption_unavailable"
      ? "O Instagram não entregou uma legenda que pudesse ser filtrada."
      : error instanceof HttpError && error.code === "instagram_no_public_links"
      ? "O perfil público não retornou links de publicações."
      : "Falha no processamento. Consulte os eventos de execução.";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO work_job_attempts (id, job_id, tenant_id, attempt, outcome, error)
        SELECT ?, id, tenant_id, total_attempts, 'failed', ? FROM work_jobs WHERE id = ? AND lease_token = ? AND state = 'processing'`)
        .bind(crypto.randomUUID(), detail, id, token),
      env.DB.prepare(`UPDATE work_jobs SET state = CASE WHEN attempts >= 3 OR ? = 1 THEN 'failed' ELSE 'pending' END,
        lease_token = NULL, lease_until = NULL, last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ? AND lease_token = ?`)
        .bind(error instanceof ProviderQuotaError || id.startsWith('radar:') || isManagedInstagram(id) || isManagedWeb(id) ? 1 : 0, detail, id, job.tenant_id, token),
    ]);
    if (job.source_id) await env.DB.prepare("UPDATE sources SET last_error = ?, status=CASE WHEN status IN ('active','error') THEN 'error' ELSE status END, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?")
      .bind(detail, job.source_id, job.tenant_id).run();
    if (job.run_id) await refreshRun(env, job.run_id, job.tenant_id);
    throw error;
  } finally {
    if (isManagedInstagram(id) || isManagedWeb(id)) await closeManagedInstagram(env,job.tenant_id,id);
    if (isManagedWeb(id)) await closeManagedWeb(env,job.tenant_id,id);
  }
  if (job.run_id) await refreshRun(env, job.run_id, job.tenant_id);
}

export async function retryJob(env: Env, tenantId: string, id: string) {
  const job = await env.DB.prepare(`UPDATE work_jobs SET state = 'pending', attempts = 0, lease_token = NULL, lease_until = NULL,
    updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ? AND state = 'failed' AND id NOT LIKE 'radar:%' AND id NOT LIKE 'instagram-managed:%' AND id NOT LIKE 'web-managed:%' AND (kind<>'collect_source' OR EXISTS(SELECT 1 FROM sources s WHERE s.id=work_jobs.source_id AND s.tenant_id=work_jobs.tenant_id AND s.deleted_at IS NULL)) RETURNING run_id`)
    .bind(id, tenantId).first<{ run_id: string | null }>();
  if (!job) throw new HttpError(409, "O trabalho não existe nesta empresa ou não está em falha.", "job_not_retryable");
  if (job.run_id) await refreshRun(env, job.run_id, tenantId);
  return dispatchJobs(env, tenantId);
}

export async function listJobs(env: Env, tenantId: string, offset = 0) {
  const meteredJoin = `LEFT JOIN historical_recovery_items r ON r.tenant_id=j.tenant_id
    AND r.mention_id=j.mention_id AND r.source_mode='radar'`;
  const mentionJoin = "LEFT JOIN mentions m ON m.id=j.mention_id AND m.tenant_id=j.tenant_id";
  const state = "COALESCE(r.state,CASE WHEN m.status='dismissed' AND j.kind='classify_mention' THEN 'ineligible' END,j.state)";
  const rows = await env.DB.prepare(`SELECT j.id, j.kind, ${state} AS state,
    COALESCE(r.attempts,j.attempts) AS attempts, COALESCE(r.attempts,j.total_attempts) AS total_attempts,
    CASE WHEN r.mention_id IS NULL THEN j.last_error END AS last_error, r.mention_id IS NOT NULL AS metered,
    j.found, j.created, j.run_id, j.created_at, j.updated_at, s.name AS source_name, m.title AS mention_title
    FROM work_jobs j LEFT JOIN sources s ON s.id = j.source_id AND s.tenant_id = j.tenant_id
    ${mentionJoin}
    ${meteredJoin}
    WHERE j.tenant_id = ? ORDER BY j.created_at DESC, j.id DESC LIMIT 50 OFFSET ?`).bind(tenantId, offset).all();
  const counts = await env.DB.prepare(`SELECT ${state} AS state, COUNT(*) AS count
    FROM work_jobs j ${mentionJoin} ${meteredJoin} WHERE j.tenant_id = ? GROUP BY ${state}`).bind(tenantId).all();
  return { items: rows.results, counts: counts.results, offset };
}
