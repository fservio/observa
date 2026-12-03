import { HttpError } from "../http";
import type { AuthUser } from "../types";
import type { Ledger } from "./gateway";
import { priceVersion, type SemanticTask } from "./config";
import type { Space } from "./engine";

export class SemanticLedger implements Ledger {
  constructor(private db:D1Database,private user:AuthUser,private task:SemanticTask,private space:Space) {}

  async reserve(tenant:string,id:string,amount:number,day:string,cap:number) {
    if (tenant!==this.user.tenantId) throw new Error("access_mismatch");
    const result=await this.db.prepare(`INSERT INTO semantic_runs
      (tenant_id,request_id,actor_id,day,model,revision,dimensions,task,reserved_micro_usd,charged_micro_usd,price_version,state)
      SELECT s.tenant_id,?,u.id,?,?,?,?,?,?,?,?,'reserved'
      FROM ai_core_tenant_settings s JOIN semantic_policy p ON p.tenant_id=s.tenant_id AND p.document_egress=1
      JOIN users u ON u.tenant_id=s.tenant_id AND u.id=? AND u.status='active'
      JOIN tenants t ON t.id=s.tenant_id AND t.status='active'
      WHERE s.tenant_id=? AND s.enabled=1 AND
        ((?='embedding_query' AND p.query_egress=1) OR (?='embedding_index' AND u.role='platform_admin'))
      AND ? <= MIN(?,s.daily_micro_usd)
       - COALESCE((SELECT SUM(charged_micro_usd) FROM ai_usage_charges WHERE tenant_id=s.tenant_id AND day=?),0)
      ON CONFLICT(tenant_id,request_id) DO NOTHING RETURNING request_id`)
      .bind(id,day,this.space.model,this.space.revision,this.space.dimensions,this.task,amount,amount,priceVersion,
        this.user.id,tenant,this.task,this.task,amount,cap,day).first();
    return result!==null;
  }

  async settle(tenant:string,id:string,amount:number,tokens:number,providerId?:string,reason?:string) {
    const row=await this.db.prepare(`UPDATE semantic_runs SET state='settled',charged_micro_usd=?,input_tokens=?,provider_id=?,
      reason=?,finalized_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND request_id=? AND actor_id=? AND state='reserved'
      RETURNING request_id`).bind(amount,tokens,providerId??null,reason??null,tenant,id,this.user.id).first();
    if (!row) throw new Error("semantic_settlement_failed");
  }

  async unknown(tenant:string,id:string,reason:string) {
    await this.db.prepare(`UPDATE semantic_runs SET state='unknown',reason=?,finalized_at=CURRENT_TIMESTAMP
      WHERE tenant_id=? AND request_id=? AND actor_id=? AND state='reserved'`)
      .bind(reason,tenant,id,this.user.id).run();
  }
}

export async function reconcileEmbedding(db:D1Database,user:AuthUser,id:string,amount:number,ref:string) {
  if (!/^[a-f0-9]{64}$/u.test(id) || !Number.isSafeInteger(amount) || amount<0 || amount>1e9 ||
    typeof ref!=="string" || !/^[a-zA-Z0-9_:-]{8,128}$/u.test(ref))
    throw new HttpError(400,"Informe o valor e a referência individual do provedor.");
  const row=await db.prepare(`UPDATE OR IGNORE semantic_runs SET state='reconciled',charged_micro_usd=?,
    reconciled_by=?,provider_reference=?,finalized_at=CURRENT_TIMESTAMP
    WHERE tenant_id=? AND request_id=? AND
      (state='unknown' OR (state='reserved' AND created_at<=datetime('now','-2 minutes')))
    AND NOT EXISTS(SELECT 1 FROM ai_core_runs r WHERE r.tenant_id=semantic_runs.tenant_id AND r.provider_reference=?)
    AND NOT EXISTS(SELECT 1 FROM ai_audio_runs a WHERE a.tenant_id=semantic_runs.tenant_id AND a.provider_reference=?)
    RETURNING request_id`).bind(amount,user.id,ref,user.tenantId,id,ref,ref).first();
  if (!row) throw new HttpError(409,"Execução indisponível ou referência já utilizada.");
  return {reconciled:true};
}

export async function embeddingUsage(db:D1Database,tenant:string) {
  const result=await db.prepare(`SELECT request_id,day,model,revision,dimensions,task,reserved_micro_usd,charged_micro_usd,input_tokens,
    CASE WHEN state='reserved' AND created_at<=datetime('now','-2 minutes') THEN 'unknown' ELSE state END AS state,
    provider_id,provider_reference,price_version FROM semantic_runs WHERE tenant_id=? AND day>=date('now','-30 days')
    ORDER BY day DESC,created_at DESC,request_id LIMIT 100`).bind(tenant).all();
  return {runs:result.results,limit:100};
}
