import { HttpError } from "./http";
import type { AuthUser, Env, UserRole } from "./types";
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 as sha256Hash } from '@noble/hashes/sha2.js';

const SESSION_COOKIE = "observa_session";
const SESSION_DURATION_SECONDS = 60 * 60 * 12;
const PASSWORD_ITERATIONS = 210_000;

// Keep the exact existing algorithm and work factor on runtimes whose native
// PBKDF2 is limited. The fallback produces the same bytes as Web Crypto.
async function derivePassword(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(password);
  const key = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
  try {
    return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:salt.buffer as ArrayBuffer,iterations},key,256));
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'NotSupportedError') throw error;
    return pbkdf2Async(sha256Hash, bytes, salt, { c: iterations, dkLen: 32 });
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const result = await derivePassword(password, salt, PASSWORD_ITERATIONS);
  return `pbkdf2_sha256$${PASSWORD_ITERATIONS}$${bytesToBase64Url(salt)}$${bytesToBase64Url(result)}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, iterationValue, saltValue, expectedValue] = encoded.split("$");
  if (algorithm !== "pbkdf2_sha256" || !iterationValue || !saltValue || !expectedValue) {
    return false;
  }

  const iterations = Number(iterationValue);
  if (!Number.isSafeInteger(iterations) || iterations < 100_000 || iterations > 1_000_000) return false;
  const result = await derivePassword(password, base64UrlToBytes(saltValue), iterations);
  const expected = base64UrlToBytes(expectedValue);
  if (result.length !== expected.length) return false;

  let difference = 0;
  for (let index = 0; index < result.length; index += 1) {
    difference |= result[index] ^ expected[index];
  }
  return difference === 0;
}

function readCookie(request: Request, name: string): string | null {
  const cookies = request.headers.get("Cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) {
      const token = value.join("=");
      return /^[A-Za-z0-9_-]{43}$/u.test(token) ? token : null;
    }
  }
  return null;
}

export async function createSession(env: Env, userId: string): Promise<string> {
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256(token);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_SECONDS * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), userId, tokenHash, expiresAt)
    .run();
  return token;
}

function secureCookieFlag(env: Env): string {
  return env.APP_ENV === "production" || (env.APP_ENV === "staging" && env.WEB_ORIGIN?.startsWith("https://")) ? "; Secure" : "";
}

export function sessionCookie(token: string, env: Env): string {
  const secure = secureCookieFlag(env);
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DURATION_SECONDS}${secure}`;
}

export function clearSessionCookie(env: Env): string {
  const secure = secureCookieFlag(env);
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export async function deleteSession(request: Request, env: Env): Promise<void> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return;
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
    .bind(await sha256(token))
    .run();
}

interface AuthRow {
  session_id:string;
  id: string;
  tenant_id: string;
  tenant_name: string;
  name: string;
  email: string;
  role: UserRole;
  can_approve: number;
}

export async function requireSession(request: Request, env: Env): Promise<{user:AuthUser;sessionId:string}> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) throw new HttpError(401, "Faça login para continuar.", "unauthorized");

  const row = await env.DB.prepare(
     `SELECT s.id AS session_id,u.id, u.tenant_id, t.name AS tenant_name, u.name, u.email, u.role, u.can_approve
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN tenants t ON t.id = u.tenant_id
     WHERE s.token_hash = ? AND datetime(s.expires_at) > CURRENT_TIMESTAMP
       AND u.status = 'active' AND t.status = 'active'`,
  )
    .bind(await sha256(token))
    .first<AuthRow>();

  if (!row) throw new HttpError(401, "Sua sessão expirou.", "session_expired");
  return {sessionId:row.session_id,user:{
    id: row.id,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name,
    name: row.name,
    email: row.email,
    role: row.role,
    canApprove: row.can_approve === 1,
  }};
}

export async function requireUser(request:Request,env:Env):Promise<AuthUser> {
  return (await requireSession(request,env)).user;
}

export function requireRole(user: AuthUser, roles: UserRole[]): void {
  if (!roles.includes(user.role)) {
    throw new HttpError(403, "Seu perfil não possui essa permissão.", "forbidden");
  }
}
