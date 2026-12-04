import {meteredEnvironment} from "../finops/dispatch";
import { HttpError } from "../http";
import type { AuthUser, Env } from "../types";
import type { Config, Model } from "./core";

export const PRICE_VERSION = "openai-standard-2026-12-02";
export const POLICY_VERSION = "observa-analysis-v2";
export const MODELS = [
  { id: "gpt-5.4-mini-2026-03-17", inputUsdPerMillion: .75, outputUsdPerMillion: 4.5, maxOutput: 1200 },
  { id: "gpt-5.5-2026-04-23", inputUsdPerMillion: 5, outputUsdPerMillion: 30, maxOutput: 1600 },
] as const satisfies readonly Model[];
const model = (id: string | undefined) => MODELS.find(item => item.id === id);
const MAX_BUDGET = 1_000_000_000;

export interface Settings {
  enabled: boolean;
  dailyMicroUsd: number;
  routineModel: string;
  strategicModel: string;
}

interface Row {
  enabled: number;
  daily_micro_usd: number;
  routine_model: string;
  strategic_model: string;
}

export function pilotAvailable(env: Env, user: AuthUser) {
  return meteredEnvironment(env) && env.AI_CORE_ENABLED === "true" &&
    ["platform_admin", "tenant_admin", "operator"].includes(user.role);
}

export async function readPilotSettings(env: Env, tenant: string): Promise<Settings> {
  const row = await env.DB.prepare(`SELECT enabled, daily_micro_usd, routine_model, strategic_model
    FROM ai_core_tenant_settings WHERE tenant_id = ?`).bind(tenant).first<Row>();
  return {
    enabled: row?.enabled === 1,
    dailyMicroUsd: row?.daily_micro_usd ?? 0,
    routineModel: row?.routine_model ?? MODELS[0].id,
    strategicModel: row?.strategic_model ?? MODELS[0].id,
  };
}

export function generationConfig(settings: Settings): Config {
  const routine = model(settings.routineModel), strategic = model(settings.strategicModel);
  if (!routine || !strategic) throw new HttpError(503, "Modelo do piloto indisponível.", "invalid_model_config");
  return { enabled: settings.enabled, dailyMicroUsd: settings.dailyMicroUsd, routine, strategic };
}

export async function savePilotSettings(env: Env, actor: AuthUser, input: Partial<Settings>) {
  const { enabled, dailyMicroUsd, routineModel, strategicModel } = input;
  if (typeof enabled !== "boolean" || typeof dailyMicroUsd !== "number" || !Number.isSafeInteger(dailyMicroUsd) ||
      dailyMicroUsd < 1 || dailyMicroUsd > MAX_BUDGET || !model(routineModel) || !model(strategicModel)) {
    throw new HttpError(400, "Informe orçamento diário e modelos do catálogo.", "invalid_pilot_settings");
  }
  await env.DB.prepare(`INSERT INTO ai_core_tenant_settings
    (tenant_id, enabled, daily_micro_usd, routine_model, strategic_model, updated_by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET enabled = excluded.enabled, daily_micro_usd = excluded.daily_micro_usd,
    routine_model = excluded.routine_model, strategic_model = excluded.strategic_model,
    updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
    .bind(actor.tenantId, Number(enabled), dailyMicroUsd, routineModel!, strategicModel!, actor.id).run();
  return readPilotSettings(env, actor.tenantId);
}
