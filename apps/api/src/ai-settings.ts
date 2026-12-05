import { TEXT_MODEL } from "./ai-core/config";
import { encryptCredentials, decryptCredentials } from "./credentials";
import { HttpError } from "./http";
import type { Env } from "./types";

interface SettingsRow {
  model: string;
  enabled: number;
  ciphertext: string | null;
  initialization_vector: string | null;
  updated_at: string;
}

async function readSettings(env: Env, tenantId: string) {
  return env.DB.prepare("SELECT model, enabled, ciphertext, initialization_vector, updated_at FROM tenant_ai_settings WHERE tenant_id = ?")
    .bind(tenantId).first<SettingsRow>();
}

export async function getAISettings(env: Env, tenantId: string) {
  const row = await readSettings(env, tenantId);
  const source=row?.ciphertext?"cms":env.APP_ENV!=="production"&&env.OPENAI_API_KEY?"server":"none";
  return {
    model: env.APP_ENV === "production" ? TEXT_MODEL.id : row?.model ?? env.OPENAI_MODEL ?? TEXT_MODEL.id,
    enabled: row ? Boolean(row.enabled) : true,
    configured: source!=="none",
    credentialSource: source,
    vaultReady: Boolean(env.CREDENTIALS_ENCRYPTION_KEY),
    updatedAt: row?.updated_at ?? null,
  };
}

export function validateAISettings(input: { model?: unknown; enabled?: unknown; apiKey?: unknown }) {
  if (typeof input.model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/u.test(input.model)) {
    throw new HttpError(400, "Informe um identificador de modelo válido.", "invalid_model");
  }
  if (typeof input.enabled !== "boolean" || (input.apiKey !== undefined && typeof input.apiKey !== "string")) {
    throw new HttpError(400, "Configuração de IA inválida.", "invalid_ai_settings");
  }
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (apiKey && (apiKey.length > 512 || !/^[!-~]+$/u.test(apiKey))) {
    throw new HttpError(400, "A chave informada é inválida.", "invalid_api_key");
  }
  return { model: input.model, enabled: input.enabled, apiKey };
}

export async function saveAISettings(env: Env, tenantId: string, actorId: string, body: Parameters<typeof validateAISettings>[0]) {
  const input = validateAISettings(body);
  if (env.APP_ENV === "production" && input.model !== TEXT_MODEL.id) {
    throw new HttpError(400, `O modelo de texto configurado para esta instalação é ${TEXT_MODEL.id}.`, "invalid_model");
  }
  const encrypted = input.apiKey ? await encryptCredentials(env, tenantId, "openai", { apiKey: input.apiKey }) : null;
  await env.DB.prepare(`INSERT INTO tenant_ai_settings
    (tenant_id, model, enabled, ciphertext, initialization_vector, updated_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET model = excluded.model, enabled = excluded.enabled,
      ciphertext = COALESCE(excluded.ciphertext, tenant_ai_settings.ciphertext),
      initialization_vector = COALESCE(excluded.initialization_vector, tenant_ai_settings.initialization_vector),
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
    .bind(tenantId, input.model, input.enabled ? 1 : 0, encrypted?.ciphertext ?? null, encrypted?.initializationVector ?? null, actorId).run();
  return getAISettings(env, tenantId);
}

export async function resolveAIEnv(env: Env, tenantId: string): Promise<Env> {
  const row = await readSettings(env, tenantId);
  if (row && !row.enabled) throw new HttpError(503, "A IA está desativada nas configurações.", "ai_disabled");
  const credentials = row?.ciphertext && row.initialization_vector
    ? await decryptCredentials(env, tenantId, "openai", row.ciphertext, row.initialization_vector) : null;
  return { ...env, OPENAI_MODEL: env.APP_ENV === "production" ? TEXT_MODEL.id : row?.model ?? env.OPENAI_MODEL ?? TEXT_MODEL.id, OPENAI_API_KEY: credentials?.apiKey ?? (env.APP_ENV==="production" ? undefined : env.OPENAI_API_KEY) };
}
