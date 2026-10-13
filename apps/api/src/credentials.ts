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
