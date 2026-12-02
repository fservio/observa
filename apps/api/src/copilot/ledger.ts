import { D1Ledger } from "../ai-core/ledger";
import { PRICE_VERSION,POLICY_VERSION } from "../ai-core/config";
import type { Task } from "../ai-core/core";
import type { AuthUser } from "../types";
import type { Mode } from "./engine";

export const COPILOT_RESERVE_SQL = `INSERT INTO ai_core_runs
  (tenant_id, day, request_id, actor_id,reserved_micro_usd,charged_micro_usd,model,task,price_version,policy_version,state,copilot_mode)
  SELECT s.tenant_id,?,?,u.id,?,?,?,?,?,?,'reserved',p.mode
  FROM ai_core_tenant_settings s JOIN copilot_mode_policy p ON p.tenant_id=s.tenant_id AND p.mode=? AND p.allow_egress=1
  JOIN users u ON u.tenant_id=s.tenant_id AND u.id=? AND u.status='active'
  JOIN tenants t ON t.id=s.tenant_id AND t.status='active'
  JOIN sessions scope ON scope.id=? AND scope.user_id=u.id AND datetime(scope.expires_at)>CURRENT_TIMESTAMP
  WHERE s.tenant_id=? AND s.enabled=1 AND u.role=? AND ? IN (s.routine_model,s.strategic_model)
  AND ? <= MIN(?,s.daily_micro_usd)
    - COALESCE((SELECT SUM(charged_micro_usd) FROM ai_core_runs WHERE tenant_id=s.tenant_id AND day=?),0)
    - COALESCE((SELECT SUM(charged_micro_usd) FROM semantic_runs WHERE tenant_id=s.tenant_id AND day=?),0)
  AND NOT EXISTS(SELECT 1 FROM ai_core_runs c WHERE c.tenant_id=s.tenant_id AND c.actor_id=u.id
    AND c.copilot_mode IS NOT NULL AND c.state='reserved' AND c.created_at>datetime('now','-2 minutes'))
  AND (SELECT count(*) FROM ai_core_runs c WHERE c.tenant_id=s.tenant_id
    AND c.copilot_mode IS NOT NULL AND c.state='reserved' AND c.created_at>datetime('now','-2 minutes')) < 2
  ON CONFLICT(tenant_id,request_id) DO NOTHING RETURNING request_id`;

export class CopilotLedger extends D1Ledger {
  constructor(private dbCopilot:D1Database,private user:AuthUser,private mode:Mode,private sessionId:string) {
    super(dbCopilot,user.id);
  }
  override async reserve(tenant:string,day:string,id:string,amount:number,cap:number,model:string,task:Task) {
    if (tenant!==this.user.tenantId) return false;
    return Boolean(await this.dbCopilot.prepare(COPILOT_RESERVE_SQL)
      .bind(day,id,amount,amount,model,task,PRICE_VERSION,POLICY_VERSION,this.mode,this.user.id,this.sessionId,
        tenant,this.user.role,model,amount,cap,day,day).first());
  }

  async checkLive(id:string) {
    return Boolean(await this.dbCopilot.prepare(`SELECT 1 FROM ai_core_runs r
      JOIN copilot_mode_policy p ON p.tenant_id=r.tenant_id AND p.mode=r.copilot_mode AND p.allow_egress=1
      JOIN ai_core_tenant_settings s ON s.tenant_id=r.tenant_id AND s.enabled=1 AND r.model IN (s.routine_model,s.strategic_model)
      WHERE r.tenant_id=? AND r.actor_id=? AND r.request_id=? AND r.state='reserved'
      AND r.created_at>datetime('now','-1 minute')`).bind(this.user.tenantId,this.user.id,id).first());
  }
}
export async function reserveOperation(db:D1Database,user:AuthUser,id:string,now=Date.now()) {
  return Boolean(await db.prepare(`INSERT INTO copilot_operations(tenant_id,request_id,actor_id,expires_ms)
    SELECT u.tenant_id,?,u.id,? FROM users u JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
    WHERE u.tenant_id=? AND u.id=? AND u.status='active' AND u.role=?
    AND NOT EXISTS(SELECT 1 FROM copilot_operations p WHERE p.tenant_id=u.tenant_id AND p.actor_id=u.id
      AND p.active=1 AND p.expires_ms>?)
    AND (SELECT count(*) FROM copilot_operations p WHERE p.tenant_id=u.tenant_id AND p.active=1 AND p.expires_ms>?) < 2
    ON CONFLICT(tenant_id,request_id) DO NOTHING RETURNING request_id`)
    .bind(id,now+120000,user.tenantId,user.id,user.role,now,now).first());
}
export async function operationActive(db:D1Database,user:AuthUser,id:string,now=Date.now()) {
  return Boolean(await db.prepare(`SELECT 1 FROM copilot_operations WHERE tenant_id=? AND actor_id=? AND request_id=?
    AND active=1 AND expires_ms>?`).bind(user.tenantId,user.id,id,now).first());
}
export async function finishOperation(db:D1Database,user:AuthUser,id:string) {
  await db.prepare("UPDATE copilot_operations SET active=0 WHERE tenant_id=? AND actor_id=? AND request_id=?")
    .bind(user.tenantId,user.id,id).run();
}
