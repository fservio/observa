import { CoreError, type Ledger, type Task, type Usage } from "./core";
import { POLICY_VERSION, PRICE_VERSION } from "./config";
import { HttpError } from "../http";

export const RESERVE_SQL = `INSERT INTO ai_core_runs
  (tenant_id, day, request_id, actor_id, reserved_micro_usd, charged_micro_usd, model, task, price_version, policy_version, state)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved'
  FROM ai_core_tenant_settings settings
  WHERE settings.tenant_id = ? AND settings.enabled = 1 AND ? IN (settings.routine_model, settings.strategic_model)
  AND ? <= MIN(?, settings.daily_micro_usd) - COALESCE(
    (SELECT SUM(charged_micro_usd) FROM ai_core_runs WHERE tenant_id = settings.tenant_id AND day = ?), 0)
    - COALESCE((SELECT SUM(charged_micro_usd) FROM semantic_runs WHERE tenant_id=settings.tenant_id AND day=?),0)
  ON CONFLICT(tenant_id, request_id) DO NOTHING`;

export class D1Ledger implements Ledger {
  private readonly started = Date.now();
  constructor(private readonly db: D1Database, private readonly actor: string) {}

  async reserve(tenantId: string, day: string, requestId: string, amount: number, cap: number, model: string, task: Task) {
    const result = await this.db.prepare(RESERVE_SQL).bind(tenantId, day, requestId, this.actor, amount, amount, model,
      task, PRICE_VERSION, POLICY_VERSION, tenantId, model, amount, cap, day, day).run();
    if (!result.success || typeof result.meta.changes !== "number") throw new CoreError("ledger_error");
    return result.meta.changes === 1;
  }

  async settle(tenantId: string, requestId: string, amount: number, usage: Usage, providerId?: string, reason?: string) {
    const result = await this.db.prepare(`UPDATE ai_core_runs SET charged_micro_usd = ?, input_tokens = ?,
      output_tokens = ?, provider_id = ?, reason = ?, latency_ms = ?, state = 'settled', finalized_at = CURRENT_TIMESTAMP
      WHERE tenant_id = ? AND request_id = ? AND state = 'reserved'`)
      .bind(amount, usage.input, usage.output, providerId ?? null, reason ?? null, Date.now() - this.started, tenantId, requestId).run();
    if (!result.success || result.meta.changes !== 1) throw new CoreError("ledger_settle_error");
  }

  async unknown(tenantId: string, requestId: string, code: string) {
    await this.db.prepare(`UPDATE ai_core_runs SET state = 'unknown', reason = ?, latency_ms = ?, finalized_at = CURRENT_TIMESTAMP
      WHERE tenant_id = ? AND request_id = ? AND state = 'reserved'`)
      .bind(code, Date.now() - this.started, tenantId, requestId).run();
  }
}

export async function listPilotUsage(db: D1Database, tenant: string) {
  const day = new Date().toISOString().slice(0, 10);
  const totals = await db.prepare(`SELECT COALESCE(SUM(charged_micro_usd), 0) AS charged,
    COALESCE(SUM(CASE WHEN state IN ('reserved', 'unknown') THEN charged_micro_usd ELSE 0 END), 0) AS pending
    FROM (SELECT tenant_id,day,charged_micro_usd,state FROM ai_core_runs
      UNION ALL SELECT tenant_id,day,charged_micro_usd,state FROM semantic_runs)
    WHERE tenant_id = ? AND day = ?`).bind(tenant, day).first<{ charged: number; pending: number }>();
  const runs = await db.prepare(`SELECT request_id, day, model, task, reserved_micro_usd, charged_micro_usd,
    CASE WHEN state = 'reserved' AND created_at <= datetime('now', '-2 minutes') THEN 'unknown' ELSE state END AS state,
    provider_id, reason, input_tokens, output_tokens, latency_ms, price_version, policy_version, provider_reference
    FROM ai_core_runs WHERE tenant_id = ? AND day >= date('now', '-30 days')
    ORDER BY day DESC, created_at DESC, request_id LIMIT 100`).bind(tenant).all();
  return { day, totals, runs: runs.results, limit: 100 };
}

// The actor must resolve an individual charge from provider records. A daily invoice
// total or missing usage record cannot establish a zero charge for a request.
export async function reconcileRun(db: D1Database, tenant: string, actor: string, requestId: string, amount: number, reference: string) {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000_000 ||
      typeof reference !== "string" || !/^[a-zA-Z0-9_:-]{8,128}$/u.test(reference)) {
    throw new HttpError(400, "Informe valor e referência individual do provedor.", "invalid_reconciliation");
  }
  const result = await db.prepare(`UPDATE OR IGNORE ai_core_runs SET state = 'reconciled',
    charged_micro_usd = ?, reconciled_by = ?, provider_reference = ?, finalized_at = CURRENT_TIMESTAMP
    WHERE tenant_id = ? AND request_id = ? AND
      (state = 'unknown' OR (state = 'reserved' AND created_at <= datetime('now', '-2 minutes')))
      AND NOT EXISTS(SELECT 1 FROM semantic_runs e WHERE e.tenant_id=ai_core_runs.tenant_id AND e.provider_reference=?)`)
    .bind(amount, actor, reference, tenant, requestId, reference).run();
  if (!result.success || result.meta.changes !== 1) {
    throw new HttpError(409, "Execução indisponível para conciliação ou referência já utilizada.", "reconcile_conflict");
  }
  return { reconciled: true };
}
