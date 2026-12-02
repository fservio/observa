import { ShieldError } from "./perimeter";
export interface CounterStore {
  increment(key: string, windowStart: number, expiresAt: number, ceiling: number): Promise<number>;
}
export const UPSERT_COUNTER = `INSERT INTO shield_rate_windows
  (scope_key, window_start, expires_at, attempts) VALUES (?, ?, ?, 1)
  ON CONFLICT(scope_key, window_start) DO UPDATE SET
  attempts = MIN(shield_rate_windows.attempts + 1, ?)
  RETURNING attempts`;
interface Statement {
  bind(...values: (string | number)[]): Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}
export function d1Counter(db: {prepare(sql: string): Statement}): CounterStore {
  return {async increment(key, start, expiry, ceiling) {
    const result = await db.prepare(UPSERT_COUNTER).bind(key, start, expiry, ceiling)
      .first<{attempts:number}>();
    if (!result || !Number.isSafeInteger(result.attempts) || result.attempts < 1)
      throw new Error("counter_unavailable");
    return result.attempts;
  }};
}
export async function scopeKey(secret: string, scope: string, parts: readonly string[]): Promise<string> {
  if (new TextEncoder().encode(secret).length < 32) throw new Error("invalid_rate_secret");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  const hash = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify([scope,...parts])));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}
export async function enforceLimit(store: CounterStore, key: string, limit: number,
  windowSeconds: number, now = Date.now()): Promise<void> {
  if (![limit,windowSeconds].every(v => Number.isSafeInteger(v) && v > 0 && v <= 1_000_000)
      || !Number.isFinite(now) || now < 0) throw new Error("invalid_rate_config");
  const seconds = Math.floor(now/1000);
  const start = Math.floor(seconds/windowSeconds)*windowSeconds;
  let count: number;
  try { count = await store.increment(key,start,start+windowSeconds,limit+1); }
  catch { throw new ShieldError(503,"security_counter_unavailable"); }
  if (!Number.isSafeInteger(count) || count < 1)
    throw new ShieldError(503,"security_counter_unavailable");
  if (count > limit) throw new ShieldError(429,"rate_limited",start+windowSeconds-seconds);
}
