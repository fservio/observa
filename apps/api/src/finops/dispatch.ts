import {HttpError} from "../http";
import {productionInternal} from "../production";
import type {Env} from "../types";

export type MeteredService="openai"|"embedding"|"transcription"|"external_api";

// Existing per-module flags still control exposure and independent release.
export function meteredEnvironment(env:Env):boolean{
  return env.APP_ENV==="staging"||
    (productionInternal(env)&&env.FINOPS_METERED_EGRESS_ENABLED==="true");
}

// An atomic claim immediately before sending ensures a second attempt or a
// removed/replaced policy cannot reuse a hold. Unknown outcomes remain held.
export async function claimMeteredDispatch(env:Env,tenant:string,service:MeteredService,requestId:string){
  if(env.APP_ENV!=="production")return;
  if(!meteredEnvironment(env))throw unavailable();
  const result=await env.DB.prepare(`WITH current_ms(value) AS (VALUES(CAST(unixepoch('subsec')*1000 AS INTEGER)))
    INSERT INTO finops_meter_dispatches(meter_id,dispatched_ms)
    SELECT m.id,n.value
    FROM finops_meter_entries m
    JOIN finops_obligations o ON o.id='meter:'||m.id AND o.tenant_id=m.tenant_id AND o.state='reserved'
    JOIN tenants t ON t.id=m.tenant_id AND t.status='active'
    CROSS JOIN current_ms n
    LEFT JOIN finops_monthly_balance monthly ON m.rate_reference LIKE 'PTAX:%'
    LEFT JOIN finops_meter_policy p ON p.tenant_id=m.tenant_id AND p.service=m.service
      AND p.rate_reference=m.rate_reference AND p.cents_per_usd=m.cents_per_usd
    LEFT JOIN finops_allocations a ON a.tenant_id=m.tenant_id
    LEFT JOIN finops_program b ON b.id='observa' CROSS JOIN finops_exposure x
    WHERE m.tenant_id=? AND m.service=? AND m.request_id=?
      AND (monthly.cap_cents IS NOT NULL OR (
        NOT EXISTS(SELECT 1 FROM finops_monthly_balance) AND m.rate_reference NOT LIKE 'PTAX:%'
        AND p.expires_ms>n.value AND a.expires_ms>n.value AND b.valid_from_ms<=n.value AND b.expires_ms>n.value
        AND x.total_cents+b.prior_global_cents<=5000000 AND x.infrastructure_cents+b.prior_infrastructure_cents<=250000
        AND (SELECT COALESCE(SUM(e.cents),0) FROM finops_obligations e WHERE e.tenant_id=m.tenant_id AND e.state<>'released')<=a.cap_cents))
    ON CONFLICT(meter_id) DO NOTHING`).bind(tenant,service,requestId).run();
  if(result.meta.changes!==1)throw unavailable();
}
function unavailable(){
  return new HttpError(503,"Envio externo sem reserva financeira vigente.","finops_dispatch_denied");
}
