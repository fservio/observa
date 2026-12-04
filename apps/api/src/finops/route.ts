import {corsHeaders,HttpError,json} from "../http";
import {productionInternal} from "../production";
import {enforceRequestRate} from "../shield/worker";
import type {AuthUser,Env} from "../types";

// The legacy egress paths cannot yet hold or settle a global reservation.
export function requireLegacyEgressAdmission(env:Env){
  if(env.APP_ENV==="production")throw new HttpError(503,"Processamento externo aguarda integração financeira.","finops_egress_blocked");
}

const financeRoles=["platform_admin","tenant_admin","director"];
export const finopsAvailable=(env:Env,user:AuthUser)=>productionInternal(env)&&financeRoles.includes(user.role);

export async function finopsRoute(request:Request,env:Env,user:AuthUser,path:string) {
  if(path!=="/api/finops/overview")return null;
  if(!finopsAvailable(env,user))throw new HttpError(404,"Controle financeiro indisponível.");
  if(request.method!=="GET")throw new HttpError(405,"O controle financeiro é de leitura.");
  await enforceRequestRate(request,env,"finops_read",30,[user.tenantId,user.id]);
  const now=Date.now();
  const allocation=await env.DB.prepare("SELECT cap_cents AS cap,expires_ms AS expires FROM finops_allocations WHERE tenant_id=?")
    .bind(user.tenantId).first<{cap:number;expires:number}>();
  const services=await env.DB.prepare(`SELECT service,
       SUM(CASE WHEN state='realized' THEN cents END) AS realized,
       SUM(CASE WHEN state='reserved' THEN cents END) AS reserved,
       SUM(CASE WHEN state='uncertain' THEN cents END) AS uncertain
       FROM finops_obligations WHERE tenant_id=? AND state<>'released' GROUP BY service ORDER BY service`)
      .bind(user.tenantId).all();
  const program=await env.DB.prepare(`SELECT CASE WHEN p.valid_from_ms<=? AND p.expires_ms>?
    AND p.prior_global_cents+x.total_cents<5000000 AND p.prior_infrastructure_cents+x.infrastructure_cents<250000
    THEN 1 ELSE 0 END AS usable FROM finops_program p CROSS JOIN finops_exposure x`).bind(now,now).first<{usable:number}>();
  return json({services:services.results,allocation,infrastructureCap:250000,programCap:5000000,
    admission:!program?"reconciliation_required":!program.usable||!allocation||allocation.expires<=now?"blocked":"budget_registered",
    externalProcessingConnected:false},200,corsHeaders(request,env));
}
