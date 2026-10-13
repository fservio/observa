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
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new HttpError(415, "Envie o corpo como JSON.", "invalid_content_type");
  }

  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "O JSON enviado é inválido.", "invalid_json");
  }
}

export function handleError(error: unknown, request: Request, env: Env): Response {
  const headers = corsHeaders(request, env);
  if (error instanceof HttpError) {
    return json({ error: error.code, message: error.message }, error.status, headers);
  }

  console.error(error);
  return json(
    { error: "internal_error", message: "Não foi possível concluir a solicitação." },
    500,
    headers,
  );
}
