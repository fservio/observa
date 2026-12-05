import { PRICE_VERSION, TEXT_MODEL } from "../ai-core/config";
import { minimizePublicMessage } from "../ai-core/source";
import { HttpError } from "../http";
import { draftResponse } from "../openai";
import type { AuthUser, Env } from "../types";
import { claimMeteredDispatch, meteredEnvironment } from "./dispatch";

export async function generateMeteredMentionDraft(
  env: Env,
  user: AuthUser,
  identifier: string,
  input: Parameters<typeof draftResponse>[2],
  requestId: string,
) {
  if (env.APP_ENV !== "production") return draftResponse(env, identifier, input);
  if (!meteredEnvironment(env) || !env.OPENAI_API_KEY) {
    throw new HttpError(503, "A geração de minutas precisa de uma configuração de IA ativa.");
  }

  const reserve = 30_000;
  const model = TEXT_MODEL;
  const hold = await env.DB.prepare(`INSERT INTO finops_meter_entries(
    tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
    SELECT ?1,'openai',?2,?3,q.cents_per_usd,'PTAX:'||q.quote_day,?4
    FROM finops_monthly_balance b CROSS JOIN finops_active_ptax q
    WHERE (b.used_cents+(?3*q.cents_per_usd+999999)/1000000)*100<=b.cap_cents*90
    ON CONFLICT(tenant_id,service,request_id) DO NOTHING RETURNING id,cents_per_usd`)
    .bind(user.tenantId,requestId,reserve,PRICE_VERSION).first<{id:number;cents_per_usd:number}>();
  if (!hold) throw new HttpError(429, "A geração atingiu o limite disponível. Tente novamente mais tarde.", "draft_budget_unavailable");

  let dispatched = false;
  let estimate: number | null = null;
  try {
    const publicMention = minimizePublicMessage(input.mention.slice(0,4_000)).replace(/(?<!\w)@[\w.]{2,30}/gu,"[perfil omitido]");
    await claimMeteredDispatch(env,user.tenantId,"openai",requestId);
    dispatched = true;
    const result = await draftResponse({...env,OPENAI_MODEL:model.id},identifier,{
      ...input, mention:publicMention, verifiedContext:input.verifiedContext.map(item => minimizePublicMessage(item).slice(0,4_000)),
    },{requestId,maxOutputTokens:1_100});
    if (Number.isSafeInteger(result.usage?.input_tokens) && Number.isSafeInteger(result.usage?.output_tokens)) {
      estimate = Math.ceil(result.usage!.input_tokens!*model.inputUsdPerMillion + result.usage!.output_tokens!*model.outputUsdPerMillion);
    }
    return result;
  } finally {
    await env.DB.prepare(`UPDATE finops_obligations SET state=?, cents=CASE WHEN ?=1 THEN MAX(cents,?) ELSE 0 END,
      evidence=?,recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE id=? AND tenant_id=? AND state='reserved'`)
      .bind(dispatched ? "uncertain" : "released",Number(dispatched),Math.ceil((estimate??0)*hold.cents_per_usd/1_000_000),
        estimate===null ? "mention_draft_usage_unknown" : "mention_draft_estimate_usd_micros:"+estimate,
        "meter:"+hold.id,user.tenantId).run();
  }
}
