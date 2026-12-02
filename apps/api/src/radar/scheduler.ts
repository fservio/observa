import type { Env } from "../types";
import { candidateUrl, intervalMinutes, planCollection, type Source } from "./engine";
import { radarExecutionAllowed } from "./gateway";
import { expireUnstarted, reserve } from "./ledger";

export type PlannedSource = Source & { name: string; url: string; nextAt: number; reason: string };
interface Row {
  source_id: string; name: string; base_url: string; approved_host: string; municipality_code: string;
  base_minutes: number; estimated_micros: number; enabled: number; status: string; priority: string;
  global_blocked: number; failures: number; last_attempt_ms: number | null; last_success_ms: number | null; blocked_until_ms: number | null;
}

export async function policies(env: Env, tenant: string, now: number, eligibleOnly = false) {
  const { results } = await env.DB.prepare(`SELECT p.*,s.name,s.base_url,s.status,s.priority,
    max(coalesce(h.blocked_until_ms,0),coalesce(g.blocked_until_ms,0)) AS global_blocked
    FROM radar_source_policy p JOIN sources s ON s.tenant_id=p.tenant_id AND s.id=p.source_id
    LEFT JOIN radar_backoff h ON h.scope='domain' AND h.target=p.approved_host
    LEFT JOIN radar_backoff g ON g.scope='provider' AND g.target='verified_rss'
    WHERE p.tenant_id=? AND s.deleted_at IS NULL AND s.type='rss' AND s.provider='rss'
    AND (?=0 OR (p.enabled=1 AND s.status IN ('active','error') AND coalesce(p.blocked_until_ms,0)<=?))
    ORDER BY COALESCE(p.last_attempt_ms,0),p.source_id LIMIT 201`).bind(tenant,eligibleOnly ? 1 : 0,now).all<Row>();
  const entries: PlannedSource[] = [];
  for (const row of results.slice(0, 200)) {
    if (candidateUrl(row.base_url)?.hostname !== row.approved_host) continue;
    const blockedUntil = Math.max(row.blocked_until_ms ?? 0, row.global_blocked) || null;
    const model: Source = { tenantId: tenant, id: row.source_id, host: row.approved_host, municipality: row.municipality_code,
      approved: true, enabled: row.enabled === 1 && ["active","error"].includes(row.status), access: "allowed",
      priority: row.priority === "critical" ? 1 : row.priority === "high" ? 2 : 3,
      risk: row.priority === "critical" ? "critical" : row.priority === "high" ? "attention" : "normal",
      baseMinutes: row.base_minutes, lastAttemptMs: row.last_attempt_ms, lastSuccessMs: row.last_success_ms,
      failures: row.failures, blockedUntilMs: blockedUntil, estimatedMicros: row.estimated_micros };
    entries.push({ ...model, name: row.name, url: row.base_url,
      nextAt: Math.max(row.blocked_until_ms ?? 0, row.last_attempt_ms === null ? now : row.last_attempt_ms + intervalMinutes(model) * 60_000),
      reason: blockedUntil && blockedUntil > now ? "Bloqueio do fornecedor" :
        row.failures ? "Espera progressiva após falha" : row.priority === "critical" || row.priority === "high" ? "Prioridade cadastrada" : "Intervalo regular" });
  }
  return { entries, truncated: results.length > 200 };
}

export async function scheduleRadarTenant(env: Env, tenant: string, now = Date.now()) {
  if (!radarExecutionAllowed(env)) return 0;
  await expireUnstarted(env.DB, tenant, now);
  const cfg = await env.DB.prepare("SELECT daily_micros FROM radar_budget WHERE tenant_id=?").bind(tenant).first<{ daily_micros: number }>();
  if (!cfg) return 0;
  const { entries } = await policies(env, tenant, now, true);
  const result = planCollection(tenant, entries, now, { enabled: true, maxJobs: 12, maxPerHost: 2,
    budgetMicros: cfg.daily_micros, reservedMicros: 0 });
  let accepted = 0;
  for (const item of result.jobs) {
    const run = crypto.randomUUID(), job = "radar:" + run;
    const [reserved] = await env.DB.batch([
      reserve(env.DB, { run, job, key: item.idempotencyKey + ":" + Math.floor(now / 300_000), tenant, source: item.sourceId, host: item.host,
        estimate: item.estimatedMicros, provider: "verified_rss", now }),
      env.DB.prepare(`INSERT INTO collection_runs(id,tenant_id,trigger_type,status,source_count)
        SELECT run_id,tenant_id,'scheduled','queued',1 FROM radar_reservations WHERE run_id=? AND tenant_id=?`).bind(run,tenant),
      env.DB.prepare(`INSERT INTO work_jobs(id,tenant_id,kind,run_id,source_id,trigger_type)
        SELECT job_id,tenant_id,'collect_source',run_id,source_id,'scheduled' FROM radar_reservations WHERE run_id=? AND tenant_id=?`).bind(run,tenant),
    ]);
    accepted += reserved.meta.changes;
  }
  return accepted;
}
