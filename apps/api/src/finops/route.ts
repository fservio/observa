import {requireRole} from "../auth";
import {corsHeaders,HttpError,json,readJson} from "../http";
import {meteredEnvironment} from "./dispatch";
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
  if(path!=="/api/finops/overview"&&path!=="/api/finops/reconcile")return null;
  if(!finopsAvailable(env,user))throw new HttpError(404,"Controle financeiro indisponível.");
  if(path==="/api/finops/reconcile"){
    if(request.method!=="POST")throw new HttpError(405,"Método indisponível.");
    requireRole(user, ["platform_admin"]);
    await enforceRequestRate(request,env,"finops_reconcile",20,[user.tenantId,user.id]);
    const {id,cents,reference}=await readJson<{id?:string;cents?:number;reference?:string}>(request);
    if(!id||!/^meter:[1-9]\d{0,15}$/u.test(id)||!Number.isSafeInteger(cents)||cents!<0||cents!>5_000_000||
        !reference||!/^[-A-Za-z0-9_:/.]{8,120}$/u.test(reference)) {
      throw new HttpError(400,"Informe a obrigação, a cobrança real em centavos de real e a referência do comprovante.");
    }
    const evidence="charge-brl:"+reference;
    const result=await env.DB.prepare(`UPDATE finops_obligations SET state='realized',cents=?,evidence=?,
      recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE id=? AND tenant_id=? AND state='uncertain'
        AND NOT EXISTS(SELECT 1 FROM finops_obligations WHERE tenant_id=? AND evidence=? AND state='realized')
      RETURNING id,cents`).bind(cents!,evidence,id,user.tenantId,user.tenantId,evidence).first();
    if(!result)throw new HttpError(409,"Obrigação indisponível ou comprovante já utilizado.");
    return json(result,200,corsHeaders(request,env));
  }
  if(request.method!=="GET")throw new HttpError(405,"O controle financeiro é de leitura.");
  await enforceRequestRate(request,env,"finops_read",30,[user.tenantId,user.id]);
  const now=Date.now();
  const monthly=await env.DB.prepare("SELECT cap_cents AS cap,used_cents AS used,month FROM finops_monthly_balance")
    .first<{cap:number;used:number;month:string}>();
  if(monthly){
    const [services,rate]=await Promise.all([
      env.DB.prepare(`SELECT service,
        SUM(CASE WHEN state='realized' THEN cents END) AS realized,
        SUM(CASE WHEN state='reserved' THEN cents END) AS reserved,
        SUM(CASE WHEN state='uncertain' THEN cents END) AS uncertain,
        SUM(CASE WHEN state='committed' THEN cents END) AS committed
        FROM finops_monthly_items WHERE tenant_id=? GROUP BY service ORDER BY service`).bind(user.tenantId).all(),
      env.DB.prepare(`SELECT quote_day AS day,sale_brl_micros AS saleMicros,cents_per_usd AS reserveCents,valid_until_ms AS validUntil
        FROM finops_active_ptax`).first(),
    ]);
    const percent=Math.floor(monthly.used*100/monthly.cap);
    return json({services:services.results,monthly:{...monthly,available:Math.max(0,monthly.cap-monthly.used),percent,rate},
      allocation:null,infrastructureCap:250000,programCap:5000000,
      admission:percent>=100?"blocked":"budget_registered",externalProcessingConnected:meteredEnvironment(env)&&Boolean(rate)},
    200,corsHeaders(request,env));
  }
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
