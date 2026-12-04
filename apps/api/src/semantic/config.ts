import {meteredEnvironment} from "../finops/dispatch";
import type { AuthUser, Env } from "../types";
import { assertSpace, type Space } from "./engine";

export const semanticPrices = {"text-embedding-3-small": {price:0.02,maximum:1536}, "text-embedding-3-large": {price:0.13,maximum:3072}} as const;
export const priceVersion = "openai-embedding-standard-2026-12-02";
export type SemanticTask = "embedding_query" | "embedding_index";

export function flags(env:Env) {
  const staging=env.APP_ENV==="staging";
  const preview=staging && env.SEMANTIC_PREVIEW_ENABLED==="true" &&
    /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
  const released=meteredEnvironment(env) && env.SEMANTIC_PREVIEW_ENABLED!=="true" &&
    env.SEMANTIC_ENABLED==="true" && env.SEMANTIC_RELEASE_APPROVED==="true";
  return {available:preview||released,egress:released && env.SEMANTIC_AI_EGRESS_ENABLED==="true"};
}
export function embeddingConfig(env:Env) {
  const model=env.SEMANTIC_MODEL??"text-embedding-3-small";
  if (!Object.hasOwn(semanticPrices,model)) throw new Error("invalid_semantic_model");
  const space:Space={model,revision:env.SEMANTIC_MODEL_REVISION??"memory-minimized-v1",dimensions:Number(env.SEMANTIC_DIMENSIONS??768)};
  assertSpace(space);
  const spec=semanticPrices[model as keyof typeof semanticPrices];
  if (space.dimensions>spec.maximum) throw new Error("invalid_semantic_dimensions");
  return {space,price:spec.price};
}
export async function policy(env:Env,user:AuthUser) {
  const row=await env.DB.prepare(`SELECT p.query_egress AS queryAllowed,p.document_egress AS indexAllowed,
    s.daily_micro_usd AS budget
    FROM semantic_policy p JOIN ai_core_tenant_settings s ON s.tenant_id=p.tenant_id AND s.enabled=1
    JOIN users u ON u.tenant_id=p.tenant_id AND u.id=? AND u.status='active'
    JOIN tenants t ON t.id=p.tenant_id AND t.status='active' WHERE p.tenant_id=?`)
    .bind(user.id,user.tenantId).first<{queryAllowed:number;indexAllowed:number;budget:number}>();
  return {queryAllowed:flags(env).egress && row?.queryAllowed===1 && row.indexAllowed===1,
    indexAllowed:flags(env).egress && row?.indexAllowed===1 && user.role==="platform_admin",budget:row?.budget??0};
}
