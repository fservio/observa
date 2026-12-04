import { readBoundedJson, apiPath } from "./shield/perimeter";
import { validateBody } from "./shield/schemas";
import type { Env } from "./types";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = "request_error",
  ) {
    super(message);
  }
}

export function corsHeaders(request: Request, env: Env): HeadersInit {
  const origin = request.headers.get("Origin");
  const allowedOrigin = origin === env.WEB_ORIGIN ? origin : env.WEB_ORIGIN;

  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "Content-Type, X-Bootstrap-Token",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    Vary: "Origin",
  };
}

export function json(
  data: unknown,
  status = 200,
  headers: HeadersInit = {},
): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

export async function readJson<T>(request: Request): Promise<T> {
  const path = apiPath(request);
  const maxBytes = path === "/api/auth/login" || path === "/api/auth/bootstrap" || path === "/api/copilot/ask" ? 8192 : (path.startsWith("/api/response/") || path.startsWith("/api/institutional/")) ? 16384 : path.startsWith("/api/editor/") ? 65536 : 262144;
  const body = await readBoundedJson<Record<string, unknown>>(request, maxBytes);
  validateBody(path, request.method, body);
  return body as T;
}

export function handleError(error: unknown, request: Request, env: Env): Response {
  const headers = corsHeaders(request, env);
  if (error instanceof HttpError) {
    return json({ error: error.code, message: error.message }, error.status, headers);
  }

  if (error instanceof Error && /\bfinops_rate_unavailable\b/u.test(error.message)) {
    return json({error:"finops_rate_unavailable",message:"Cotação PTAX indisponível para novas despesas em dólar."},503,headers);
  }
  if (error instanceof Error && /\bfinops_budget_unavailable\b/u.test(error.message)) {
    return json({error:"finops_budget_unavailable",message:"A reserva excede o saldo ou a prioridade permitida neste mês."},409,headers);
  }
  return json(
    { error: "internal_error", message: "Não foi possível concluir a solicitação." },
    500,
    headers,
  );
}
