import { PRICE_VERSION, TEXT_MODEL } from "../ai-core/config";
import { HttpError } from "../http";
import { testOpenAI } from "../openai";
import { OpenAIEmbeddingProvider } from "../semantic/openai-provider";
import type { AuthUser, Env } from "../types";
import { claimMeteredDispatch, meteredEnvironment } from "./dispatch";

export async function paidOpenAIProbe(env: Env, user: AuthUser, probe: "text" | "embedding") {
  if (!meteredEnvironment(env) || !env.OPENAI_API_KEY) throw new HttpError(503, "Teste pago indisponível.");
  const text = probe === "text";
  const service = text ? "openai" : "embedding";
  const capMicroUsd = text ? 10_000 : 1_000;
  const model = text ? TEXT_MODEL.id : "text-embedding-3-small";
  const hold = await env.DB.prepare(`INSERT INTO finops_meter_entries(
    tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
    SELECT ?,?, 'provider-probe:'||b.month,?,p.cents_per_usd,'PTAX:'||p.quote_day,?
    FROM finops_monthly_balance b CROSS JOIN finops_active_ptax p
    WHERE b.used_cents*100 < b.cap_cents*90 AND (b.used_cents+(?*p.cents_per_usd+999999)/1000000)*100 <= b.cap_cents*90
    ON CONFLICT(tenant_id,service,request_id) DO NOTHING RETURNING id,request_id,cents_per_usd`)
    .bind(user.tenantId, service, capMicroUsd, text ? PRICE_VERSION : "OBS-026D-provider-probe", capMicroUsd)
    .first<{id:number;request_id:string;cents_per_usd:number}>();
  if (!hold) throw new HttpError(409, "Teste já reservado neste mês ou sem saldo e cotação disponíveis.", "finops_probe_unavailable");
  await claimMeteredDispatch(env,user.tenantId,service,hold.request_id);
  let usage: {input:number;output:number} | null = null;
  let estimate: number | null = null;
  try {
    if (text) {
      const response = await testOpenAI({...env,OPENAI_MODEL:model});
      if (Number.isSafeInteger(response.usage?.input_tokens) && Number.isSafeInteger(response.usage?.output_tokens)) {
        usage = {input:response.usage!.input_tokens!,output:response.usage!.output_tokens!};
      }
    } else {
      const result = await new OpenAIEmbeddingProvider(env.OPENAI_API_KEY).embed("Teste técnico sem dados de clientes.",{
        model,revision:"obs026d-probe",dimensions:8,
      });
      usage = {input:result.tokens,output:0};
    }
    if (usage) estimate = Math.ceil(usage.input * (text ? TEXT_MODEL.inputUsdPerMillion : .02)
      + usage.output * TEXT_MODEL.outputUsdPerMillion);
  } finally {
    await env.DB.prepare(`UPDATE finops_obligations SET state='uncertain',
      cents=MAX(cents,?),evidence=?,recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE id=? AND tenant_id=? AND state='reserved'`).bind(
      Math.ceil((estimate ?? 0)*hold.cents_per_usd/1_000_000),
      estimate===null?"provider_probe_usage_unknown":"provider_probe_estimate_usd_micros:"+estimate,
      "meter:"+hold.id,user.tenantId).run();
  }
  return {ok:true,model,mode:"probe" as const,usage,estimatedMicroUsd:estimate};
}
