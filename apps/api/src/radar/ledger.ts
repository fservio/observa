import type { Env } from "../types";
import { HttpError } from "../http";

const limits = { perDomain: 2, perCollector: 12, perSearch: 4, perSource: 3 };
export type Provider = "verified_rss" | "verified_search";
type Reservation = {
  run: string; job: string; key: string; tenant: string; source: string | null; host: string;
  estimate: number; provider: Provider; now: number;
};

export function reserve(db: D1Database, entry: Reservation) {
  const day = new Date(entry.now).toISOString().slice(0, 10), bucket = Math.floor(entry.now / 300_000);
  const { run, job, key, tenant, source, host, estimate, provider } = entry;
  return db.prepare(`INSERT OR IGNORE INTO radar_reservations
    (run_id,job_id,idempotency_key,tenant_id,source_id,domain,day,bucket,provider,estimated_micros,charged_micros,state)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,'reserved'
    FROM radar_budget b JOIN tenants t ON t.id=b.tenant_id AND t.status='active'
    WHERE b.tenant_id=? AND ? <= b.daily_micros - COALESCE(
      (SELECT SUM(charged_micros) FROM radar_reservations WHERE tenant_id=b.tenant_id AND day=?),0)
    AND (SELECT COUNT(*) FROM radar_reservations WHERE domain=? AND bucket=?) < ?
    AND (SELECT COUNT(*) FROM radar_reservations WHERE provider=? AND bucket=?) < ?
    AND NOT EXISTS (SELECT 1 FROM radar_backoff WHERE blocked_until_ms>? AND
      ((scope='domain' AND target=?) OR (scope='provider' AND target=?)))
    AND (? IS NULL OR (
      (SELECT COUNT(*) FROM radar_reservations WHERE tenant_id=b.tenant_id AND source_id=? AND day=?) < ?
      AND NOT EXISTS (SELECT 1 FROM radar_reservations WHERE tenant_id=b.tenant_id AND source_id=? AND state IN ('reserved','running'))
      AND EXISTS (SELECT 1 FROM radar_source_policy p JOIN sources s ON s.id=p.source_id AND s.tenant_id=p.tenant_id
        WHERE p.tenant_id=b.tenant_id AND p.source_id=? AND p.enabled=1 AND p.approved_host=?
          AND s.type='rss' AND s.provider='rss' AND s.status IN ('active','error') AND s.deleted_at IS NULL
          AND p.estimated_micros=? AND (p.blocked_until_ms IS NULL OR p.blocked_until_ms <= ?))
    ))`).bind(run, job, key, tenant, source, host, day, bucket, provider, estimate, estimate, tenant, estimate, day,
      host, bucket, limits.perDomain, provider, bucket, provider === "verified_rss" ? limits.perCollector : limits.perSearch,
      entry.now, host, provider, source, source, day, limits.perSource, source, source, host, estimate, entry.now);
}

export async function startReservation(env: Env, tenant: string, job: string) {
  const row = await env.DB.prepare(`UPDATE radar_reservations SET state='running',request_count=1
    WHERE job_id=? AND tenant_id=? AND state='reserved' AND bucket=?
    AND (source_id IS NULL OR EXISTS (
      SELECT 1 FROM radar_source_policy p JOIN sources s ON s.id=p.source_id AND s.tenant_id=p.tenant_id
      WHERE p.tenant_id=radar_reservations.tenant_id AND p.source_id=radar_reservations.source_id AND p.enabled=1
        AND p.approved_host=radar_reservations.domain AND s.deleted_at IS NULL
        AND s.type='rss' AND s.provider='rss' AND s.status IN ('active','error')
    ))
    AND NOT EXISTS (SELECT 1 FROM radar_backoff WHERE blocked_until_ms>? AND
      ((scope='domain' AND target=radar_reservations.domain) OR (scope='provider' AND target=radar_reservations.provider)))
    RETURNING run_id`).bind(job, tenant, Math.floor(Date.now() / 300_000), Date.now()).first<{ run_id: string }>();
  if (!row) throw new HttpError(409, "Reserva Radar expirada, indisponível ou já utilizada.", "radar_reservation_unavailable");
}

export async function applyBackoff(env: Env, host: string, provider: Provider, until: number) {
  await env.DB.batch([["domain", host], ["provider", provider]].map(([scope, target]) =>
    env.DB.prepare(`INSERT INTO radar_backoff(scope,target,blocked_until_ms) VALUES (?,?,?)
      ON CONFLICT(scope,target) DO UPDATE SET blocked_until_ms=max(blocked_until_ms,excluded.blocked_until_ms)`).bind(scope,target,until)));
}

export async function finalize(env: Env, tenant: string, job: string, reported: unknown) {
  const valid = typeof reported === "number" && Number.isSafeInteger(reported) && reported >= 0 && reported <= 1_000_000_000;
  await env.DB.prepare(`UPDATE radar_reservations SET state=?,charged_micros=COALESCE(?,charged_micros),
    finalized_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND job_id=? AND state='running'`)
    .bind(valid ? "settled" : "unknown", valid ? reported : null, tenant, job).run();
  if(env.APP_ENV==="production" && reported===0) {
    await env.DB.prepare(`UPDATE finops_obligations SET state='released',cents=0,evidence='fixed_rss_no_provider_charge',
      recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE tenant_id=? AND state='uncertain' AND id=(
      SELECT 'meter:'||id FROM finops_meter_entries WHERE tenant_id=? AND service='external_api' AND request_id=?)`)
      .bind(tenant,tenant,job).run();
  }
}

export async function reconcile(env: Env, tenant: string, actor: string, job: string, amount: number, reference: string) {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000_000 || !/^[a-zA-Z0-9_-]{8,120}$/u.test(reference)) {
    throw new HttpError(400, "Informe um valor e uma referência individual do fornecedor.");
  }
  const result = await env.DB.prepare(`UPDATE OR IGNORE radar_reservations SET state='reconciled',charged_micros=?,
    provider_reference=?,reconciled_by=?,finalized_at=CURRENT_TIMESTAMP
    WHERE tenant_id=? AND job_id=? AND (state='unknown' OR (state='running' AND created_at <= datetime('now','-10 minutes')))`)
    .bind(amount, reference, actor, tenant, job).run();
  if (result.meta.changes !== 1) throw new HttpError(409, "Reserva ou referência indisponível para conciliação.");
}

export async function expireUnstarted(db: D1Database, tenant: string, now: number) {
  // Under the same D1 transaction, cancel stale outbox jobs and release only requests
  // demonstrably never started. Unknown/running attempts retain their commitments.
  const currentBucket = Math.floor(now / 300_000);
  await db.batch([
    db.prepare(`UPDATE work_jobs SET state='failed', lease_until=NULL, lease_token=NULL,
     last_error='A janela reservada do Radar expirou antes da coleta.'
     WHERE tenant_id=? AND state IN ('pending','dispatched','processing') AND EXISTS
     (SELECT 1 FROM radar_reservations r WHERE r.tenant_id=work_jobs.tenant_id AND r.job_id=work_jobs.id
       AND r.bucket<? AND r.state='reserved')`).bind(tenant, currentBucket),
    db.prepare(`UPDATE collection_runs SET status='failed',error_count=1,finished_at=CURRENT_TIMESTAMP
     WHERE tenant_id=? AND status IN ('queued','running') AND EXISTS
     (SELECT 1 FROM radar_reservations r WHERE r.tenant_id=collection_runs.tenant_id AND r.run_id=collection_runs.id
       AND r.bucket<? AND r.state='reserved')`).bind(tenant, currentBucket),
    db.prepare(`UPDATE radar_reservations SET state='settled',charged_micros=0,finalized_at=CURRENT_TIMESTAMP
     WHERE tenant_id=? AND bucket<? AND state='reserved'`).bind(tenant, currentBucket),
    db.prepare(`UPDATE radar_reservations SET state='unknown',finalized_at=CURRENT_TIMESTAMP
     WHERE tenant_id=? AND state='running' AND created_at <= datetime('now','-10 minutes')`).bind(tenant),
  ]);
}
