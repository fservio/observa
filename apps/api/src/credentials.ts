import { HttpError } from "./http";
import type { Env } from "./types";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

async function encryptionKey(env: Env): Promise<CryptoKey> {
  if (!env.CREDENTIALS_ENCRYPTION_KEY) {
    throw new HttpError(
      503,
      "A chave mestra para credenciais ainda não foi configurada.",
      "credentials_vault_not_configured",
    );
  }
  const raw = fromBase64Url(env.CREDENTIALS_ENCRYPTION_KEY);
  if (raw.byteLength !== 32) {
    throw new HttpError(500, "A chave de criptografia configurada é inválida.", "invalid_encryption_key");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptCredentials(
  env: Env,
  tenantId: string,
  sourceId: string,
  credentials: Record<string, string>,
): Promise<{ ciphertext: string; initializationVector: string }> {
  const key = await encryptionKey(env);
  const initializationVector = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`${tenantId}:${sourceId}:v1`);
  const plaintext = new TextEncoder().encode(JSON.stringify(credentials));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: initializationVector, additionalData },
    key,
    plaintext,
  );
  return {
    ciphertext: toBase64Url(new Uint8Array(ciphertext)),
    initializationVector: toBase64Url(initializationVector),
  };
}

export async function decryptCredentials(
  env: Env,
  tenantId: string,
  sourceId: string,
  ciphertext: string,
  initializationVector: string,
): Promise<Record<string, string>> {
  const key = await encryptionKey(env);
  const additionalData = new TextEncoder().encode(`${tenantId}:${sourceId}:v1`);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64Url(initializationVector),
      additionalData,
    },
    key,
    fromBase64Url(ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, string>;
}

export async function loadSourceCredentials(
  env: Env,
  tenantId: string,
  sourceId: string,
): Promise<Record<string, string>> {
  const row = await env.DB.prepare(
    `SELECT ciphertext, initialization_vector
     FROM integration_credentials
     WHERE tenant_id = ? AND source_id = ? AND status = 'configured'`,
  )
    .bind(tenantId, sourceId)
    .first<{ ciphertext: string; initialization_vector: string }>();
  if (!row) return {};
  return decryptCredentials(env, tenantId, sourceId, row.ciphertext, row.initialization_vector);
}


const SHARED_SCRAPFLY = "scrapfly:organization";

export async function sharedScrapflySettings(env: Env, tenantId: string) {
  const [saved, candidates] = await Promise.all([
    env.DB.prepare("SELECT updated_at FROM shared_scrapfly_credentials WHERE tenant_id=?")
      .bind(tenantId).first<{ updated_at: string }>(),
    env.DB.prepare(`SELECT s.id,s.name FROM sources s JOIN integration_credentials c
      ON c.tenant_id=s.tenant_id AND c.source_id=s.id AND c.provider='scrapfly' AND c.status='configured'
      WHERE s.tenant_id=? AND s.deleted_at IS NULL AND s.type='instagram' AND s.provider='scrapfly'
      ORDER BY s.name,s.id LIMIT 500`).bind(tenantId).all<{ id: string; name: string }>(),
  ]);
  return { configured: !!saved, candidates: candidates.results };
}

export async function saveSharedScrapfly(env: Env, tenantId: string, actorId: string, input: unknown) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "Escolha uma credencial cadastrada ou informe a chave Scrapfly.");
  }
  const { apiKey, sourceId } = input as { apiKey?: unknown; sourceId?: unknown };
  const fromSource = typeof sourceId === "string" && sourceId.length > 0 && sourceId.length <= 128;
  const newKey = typeof apiKey === "string" ? apiKey.trim() : "";
  if ((sourceId !== undefined && !fromSource) || (apiKey !== undefined && !newKey) ||
      fromSource === Boolean(newKey) || newKey.length > 512 || /\s/u.test(newKey)) {
    throw new HttpError(400, "Escolha uma credencial cadastrada ou informe uma única chave Scrapfly válida.");
  }
  let value = newKey;
  if (fromSource) {
    const row = await env.DB.prepare(`SELECT c.ciphertext,c.initialization_vector FROM integration_credentials c
      JOIN sources s ON s.tenant_id=c.tenant_id AND s.id=c.source_id
      WHERE c.tenant_id=? AND c.source_id=? AND c.provider='scrapfly' AND c.status='configured'
        AND s.deleted_at IS NULL AND s.provider='scrapfly' AND s.type='instagram'`)
      .bind(tenantId, sourceId as string).first<{ ciphertext: string; initialization_vector: string }>();
    if (!row) throw new HttpError(404, "Credencial Scrapfly do perfil indisponível.");
    const saved = await decryptCredentials(env, tenantId, sourceId as string, row.ciphertext, row.initialization_vector);
    value = typeof saved.apiKey === "string" ? saved.apiKey.trim() : "";
    if (!value || value.length > 512 || /\s/u.test(value)) throw new HttpError(400, "A chave do perfil está incompleta.");
  }
  const encrypted = await encryptCredentials(env, tenantId, SHARED_SCRAPFLY, { apiKey: value });
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO shared_scrapfly_credentials(tenant_id,ciphertext,initialization_vector) VALUES(?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET ciphertext=excluded.ciphertext,
        initialization_vector=excluded.initialization_vector,updated_at=CURRENT_TIMESTAMP`)
      .bind(tenantId, encrypted.ciphertext, encrypted.initializationVector),
    env.DB.prepare(`UPDATE sources SET status='paused',updated_at=CURRENT_TIMESTAMP
      WHERE tenant_id=? AND type='instagram' AND provider='scrapfly' AND status='pending_credentials' AND deleted_at IS NULL`)
      .bind(tenantId),
    env.DB.prepare(`INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,?,'integration.scrapfly_shared_saved','integration','scrapfly',?)`)
      .bind(crypto.randomUUID(), tenantId, actorId, JSON.stringify(fromSource ? { sourceId } : {})),
  ]);
  return sharedScrapflySettings(env, tenantId);
}

export async function loadInstagramScrapflyCredentials(env: Env, tenantId: string, sourceId: string) {
  const shared = await env.DB.prepare(`SELECT ciphertext,initialization_vector FROM shared_scrapfly_credentials
    WHERE tenant_id=?`).bind(tenantId).first<{ ciphertext: string; initialization_vector: string }>();
  return shared
    ? decryptCredentials(env, tenantId, SHARED_SCRAPFLY, shared.ciphertext, shared.initialization_vector)
    : loadSourceCredentials(env, tenantId, sourceId);
}
