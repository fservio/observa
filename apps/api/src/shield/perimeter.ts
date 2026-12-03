export class ShieldError extends Error {
  constructor(public readonly status: number, public readonly code: string,
    public readonly retryAfter?: number) { super(code); }
}
export interface PerimeterConfig {
  webOrigin: string;
  bootstrapEnabled?: boolean;
}
const safe = new Set(["GET", "HEAD", "OPTIONS"]);
export function apiPath(request: Request): string {
  return new URL(request.url).pathname.replace(/\/$/u, "") || "/";
}
export function guardRequest(request: Request, config: PerimeterConfig): void {
  const path = apiPath(request);
  if (path !== "/api" && !path.startsWith("/api/")) return;
  const origin = request.headers.get("Origin");
  const allowed = config.webOrigin;
  if (origin !== null && origin !== allowed) throw new ShieldError(403, "origin_denied");
  if (path === "/api/auth/bootstrap" && !config.bootstrapEnabled)
    throw new ShieldError(403, "bootstrap_disabled");
  if (request.method === "OPTIONS") {
    const method = request.headers.get("Access-Control-Request-Method");
    if (origin !== allowed) throw new ShieldError(403, "origin_required");
    if (!method || !["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method))
      throw new ShieldError(405, "method_denied");
    return;
  }
  if (!origin && request.method==="POST" && path==="/api/internal/radio/ingest") return;
  if (safe.has(request.method)) return;
  if (request.method !== "POST" && request.method !== "PUT" &&
      request.method !== "PATCH" && request.method !== "DELETE")
    throw new ShieldError(405, "method_denied");
  if (origin !== allowed)
    throw new ShieldError(403, "origin_required");
  // Do not use Sec-Fetch-Site as an authentication credential.
}
export function hardenResponse(response: Response, request: Request, config: PerimeterConfig): Response {
  const path = apiPath(request);
  if (path !== "/api" && !path.startsWith("/api/")) return response;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  headers.delete("Access-Control-Allow-Origin");
  headers.delete("Access-Control-Allow-Credentials");
  headers.delete("Access-Control-Allow-Methods");
  headers.delete("Access-Control-Allow-Headers");
  const vary = headers.get("Vary");
  if (vary !== "*" && !vary?.split(",").some(v => v.trim().toLowerCase() === "origin"))
    headers.append("Vary", "Origin");
  if (request.headers.get("Origin") === config.webOrigin) {
    headers.set("Access-Control-Allow-Origin", config.webOrigin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, X-Bootstrap-Token, X-Observa-Context, X-Observa-Editor-Revision, X-Observa-Voice-Origin, X-Observa-Voice-Aired");
  }
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}
export function errorResponse(error: ShieldError): Response {
  const headers = new Headers({"Cache-Control": "no-store"});
  if (error.retryAfter !== undefined) headers.set("Retry-After", String(error.retryAfter));
  return Response.json({error: error.code, message: "Solicitação recusada pela política de segurança."},
    {status: error.status, headers});
}
export async function readBoundedJson<T>(request: Pick<Request, "headers" | "body">, maxBytes = 262_144): Promise<T> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("invalid_limit");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new ShieldError(415, "invalid_content_type");
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
    throw new ShieldError(413, "body_too_large");
  if (!request.body) throw new ShieldError(400, "invalid_json");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal: true});
  let total = 0, content = "";
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ShieldError(413, "body_too_large");
      }
      content += decoder.decode(value, {stream: true});
    }
    content += decoder.decode();
    const data: unknown = JSON.parse(content);
    if (data === null || typeof data !== "object" || Array.isArray(data))
      throw new ShieldError(400, "invalid_json_object");
    return data as T; // Route-specific runtime schema validation still required.
  } catch (error) {
    if (error instanceof ShieldError) throw error;
    throw new ShieldError(400, "invalid_json");
  } finally { reader.releaseLock(); }
}
