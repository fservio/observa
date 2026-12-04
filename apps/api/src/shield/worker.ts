import {apiPath, guardRequest, hardenResponse, errorResponse, ShieldError, type PerimeterConfig} from "./perimeter";
import {d1Counter, enforceLimit, scopeKey} from "./rate-limit";
import {securityRecord, type SecurityEvent} from "./audit";
type Db = Parameters<typeof d1Counter>[0];
export interface ShieldEnv {
  DB: Db; WEB_ORIGIN:string; SHIELD_RATE_SECRET?:string;
  SHIELD_BOOTSTRAP_ENABLED?:string; SHIELD_CLOUDFLARE_INGRESS?:string; ENTERPRISE_DEMO?:string;
}
export async function shieldFetch<E extends ShieldEnv>(request:Request, env:E,
  route:(request:Request,env:E)=>Promise<Response>,
  handleError:(error:unknown,request:Request,env:E)=>Response):Promise<Response> {
  const path = apiPath(request);
  if (path !== "/api" && !path.startsWith("/api/")) return route(request,env);
  const config:PerimeterConfig = {webOrigin:env.WEB_ORIGIN,
    bootstrapEnabled:env.SHIELD_BOOTSTRAP_ENABLED === "true" && env.ENTERPRISE_DEMO !== "true"};
  const requestId = crypto.randomUUID();
  const started = performance.now();
  let response:Response;
  try {
    guardRequest(request,config);
    if (request.method === "POST" && ["/api/auth/login", "/api/auth/bootstrap"].includes(path)) {
      await enforceRequestRate(request, env, path, path.endsWith("/login") ? 60 : 3);
    }
    response = await route(request.method === "HEAD" ? new Request(request, { method: "GET" }) : request, env);
  } catch(error) {
    if (error instanceof ShieldError) {
      try { console.warn(JSON.stringify(securityRecord(error.code as SecurityEvent,requestId))); }
      catch { console.warn(JSON.stringify({kind:"shield.rejected",requestId,status:error.status})); }
      response = errorResponse(error);
    } else {
      response = handleError(error,request,env);
      if (response.status >= 500) console.error("shield.api_failure", { requestId, status: response.status });
      else if ([401, 403, 429].includes(response.status)) console.warn("shield.access_refused", { requestId, status: response.status });
    }
  }
  const hardened = hardenResponse(request.method === "HEAD" ? new Response(null, { status: response.status, headers: response.headers }) : response, request, config);
  hardened.headers.set("X-Request-Id",requestId);
  hardened.headers.set("Server-Timing",`worker;dur=${(performance.now()-started).toFixed(2)}`);
  return hardened;
}

// Only enable at a verified Cloudflare ingress. Never fall back to forwarded headers.
export function connectingIp(request: Request, env: ShieldEnv): string {
  const ip = env.SHIELD_CLOUDFLARE_INGRESS === "true" ? request.headers.get("CF-Connecting-IP") : null;
  if (ip && /^\d{1,3}(\.\d{1,3}){3}$/u.test(ip)) {
    const parts = ip.split(".");
    if (parts.every(part => Number(part) <= 255)) return parts.map(Number).join(".");
  }
  if (ip && ip.includes(":") && /^[a-f0-9:.]+$/iu.test(ip)) {
    try { return new URL("http://[" + ip + "]").hostname.slice(1, -1); } catch { /* invalid IPv6 */ }
  }
  throw new ShieldError(503, "security_counter_unavailable");
}

export async function enforceRequestRate(request: Request, env: ShieldEnv, scope: string, limit: number, parts: string[] = []) {
  const ip = connectingIp(request, env);
  let key: string;
  try {
    key = await scopeKey(env.SHIELD_RATE_SECRET ?? "", scope, [ip, ...parts]);
  } catch {
    throw new ShieldError(503, "security_counter_unavailable");
  }
  await enforceLimit(d1Counter(env.DB), key, limit, 300);
}

export async function cleanupRateWindows(env: ShieldEnv) {
  const statement = env.DB.prepare(
    "DELETE FROM shield_rate_windows WHERE rowid IN (SELECT rowid FROM shield_rate_windows WHERE expires_at <= ? ORDER BY expires_at LIMIT 1000)",
  );
  await statement.bind(Math.floor(Date.now() / 1000)).run();
}
