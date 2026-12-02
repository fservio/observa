import { acknowledge, inbox } from "./service";
import { corsHeaders, HttpError, json } from "../http";
import type { AuthUser, Env } from "../types";

export async function sentinelRoute(request: Request, env: Env, user: AuthUser, path: string): Promise<Response | null> {
  if (!path.startsWith("/api/sentinel/")) return null;
  const receivedOrigin = request.headers.get("Origin");
  // Same-origin GETs may omit Origin. Every mutation requires an explicit trusted origin.
  if ((receivedOrigin !== null || request.method !== "GET") && receivedOrigin !== env.WEB_ORIGIN) {
    throw new HttpError(403, "Origem não autorizada.", "sentinel_origin_denied");
  }
  const query = new URL(request.url).searchParams;
  if ((query.has("expectedTenant") && query.get("expectedTenant") !== user.tenantId) ||
      (query.has("expectedUser") && query.get("expectedUser") !== user.id)) {
    throw new HttpError(403, "A sessão mudou. Reabra o Observa para continuar.", "sentinel_session_changed");
  }
  if (env.SENTINEL_ENABLED !== "true") throw new HttpError(503, "Sentinel desativado neste ambiente.", "sentinel_disabled");

  const headers = corsHeaders(request, env);
  if (request.method === "GET" && path === "/api/sentinel/inbox") return json(await inbox(env, user), 200, headers);
  const match = path.match(/^\/api\/sentinel\/alerts\/([a-f0-9]{32})\/ack$/u);
  if (request.method === "POST" && match) return json(await acknowledge(env, user, match[1]!), 200, headers);
  throw new HttpError(404, "Rota não encontrada.");
}
