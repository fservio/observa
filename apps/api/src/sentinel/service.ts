import { CLOSE, OPEN, SCAN, LIST, COUNT, ACK, RECEIPT } from './sql';
import type { AuthUser, Env } from '../types';
import { HttpError } from '../http';

export const SENTINEL_CRON = "*/5 * * * *";

export async function scanTenant(env: Env, tenantId: string) {
  // Stored pressure is a staging experiment. The dashboard recalculates moving windows.
  const recordedPressure = env.APP_ENV === "staging" && env.SENTINEL_RECORDED_PRESSURE_ENABLED === "true" ? 1 : 0;
  return env.DB.batch([
    env.DB.prepare(CLOSE).bind(tenantId, recordedPressure),
    env.DB.prepare(OPEN).bind(tenantId, recordedPressure),
    env.DB.prepare(SCAN).bind(tenantId),
  ]);
}

export async function scanSentinel(env: Env) {
  const started = Date.now();
  const metrics = { tenants: 0, failed: 0, rowsRead: 0, rowsWritten: 0, opened: 0, closed: 0 };
  try {
    const tenants = await env.DB.prepare("SELECT id FROM tenants WHERE status='active' ORDER BY id").all<{id:string}>();
    metrics.tenants = tenants.results.length;
    metrics.rowsRead += tenants.meta?.rows_read ?? 0;
    for (const tenant of tenants.results) {
      try {
        const result = await scanTenant(env, tenant.id);
        for (const step of result) {
          metrics.rowsRead += step.meta?.rows_read ?? 0;
          metrics.rowsWritten += step.meta?.rows_written ?? 0;
        }
        metrics.closed += result[0].meta?.changes ?? 0;
        metrics.opened += result[1].meta?.changes ?? 0;
      } catch {
        metrics.failed++;
      }
    }
    if (metrics.failed > 0) throw new Error("Sentinel: tenant scan failed");
  } catch (error) {
    console.error("sentinel.scan_failed", { failedTenants: metrics.failed });
    throw error;
  } finally {
    console.info("sentinel.scan", { ...metrics, durationMs: Date.now() - started });
  }
}

export async function inbox(env: Env, user: AuthUser) {
  const results = await env.DB.batch([
    env.DB.prepare(LIST).bind(user.id,user.tenantId),
    env.DB.prepare(COUNT).bind(user.id,user.tenantId),
    env.DB.prepare('SELECT completed_at FROM sentinel_scan_state WHERE tenant_id=?').bind(user.tenantId),
  ]);
  return {
    items: results[0].results,
    unread: Number((results[1].results[0] as {total?:number}|undefined)?.total ?? 0),
    lastScanAt: (results[2].results[0] as {completed_at?:string}|undefined)?.completed_at ?? null,
    generatedAt: new Date().toISOString(),
  };
}
export async function acknowledge(env: Env, user: AuthUser, id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new HttpError(404,'Alerta não encontrado.');
  const results = await env.DB.batch([
    env.DB.prepare(ACK).bind(user.id,user.tenantId,id),
    env.DB.prepare(RECEIPT).bind(user.id,user.tenantId,id),
  ]);
  const row = results[1].results[0] as {acknowledged_at?:string}|undefined;
  if (!row?.acknowledged_at) throw new HttpError(404,'Alerta não encontrado.');
  return { acknowledgedAt: row.acknowledged_at };
}
