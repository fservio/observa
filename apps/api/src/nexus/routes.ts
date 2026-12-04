import {productionInternal} from "../production";
import { flags as semanticFlags } from "../semantic/config";
import { territorialCoverage } from "../radar/coverage";
import { radarExecutionAllowed } from "../radar/gateway";
import { requireRole } from "../auth";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env, UserRole } from "../types";
import { inspectMentions, NEXUS_PERIODS } from "./adapter";
import { coverage, territorialAnomaly } from "./coverage";

const REVIEW_ROLES: UserRole[] = ["platform_admin", "tenant_admin"];
const DAY = 86_400_000;

export function nexusAvailable(env: Env, user: AuthUser) {
  return (env.APP_ENV === "staging" || productionInternal(env)) && env.NEXUS_ENABLED === "true" && REVIEW_ROLES.includes(user.role);
}

export async function nexusRoute(request: Request, env: Env, user: AuthUser, path: string): Promise<Response | null> {
  if (path !== "/api/nexus/analysis") return null;
  if (request.method !== "POST" || (env.APP_ENV !== "staging" && !productionInternal(env)) || env.NEXUS_ENABLED !== "true") {
    throw new HttpError(404, "Revisão de relações indisponível.", "nexus_unavailable");
  }
  requireRole(user, REVIEW_ROLES);
  const input = await readJson<{ days?: number; expectedUser?: string; expectedTenant?: string }>(request);
  if (input.expectedUser !== user.id || input.expectedTenant !== user.tenantId) {
    throw new HttpError(403, "A sessão mudou. Reabra o Observa para continuar.", "nexus_session_changed");
  }
  const days = input.days ?? 2;
  if (!NEXUS_PERIODS.some(period => period === days)) throw new HttpError(400, "Escolha uma janela de 1, 2, 7 ou 90 dias.", "invalid_period");
  // Atomic cap across isolates; includes user and tenant, with no raw IP persisted by Shield.
  await enforceRequestRate(request, env, "nexus_analysis", 6, [user.tenantId, user.id]);
  const now = Date.now();
  const end = new Date(now).toISOString();
  const { municipalities, ...analysis } = await inspectMentions(env.DB, user.tenantId, new Date(now - days * DAY).toISOString(), end, semanticFlags(env).available);
  const expected = env.RADAR_PREVIEW_ENABLED === "true" || radarExecutionAllowed(env)
    ? await territorialCoverage(env,user.tenantId,municipalities.map(city => ({ code:city.code,signals:city.sampledMentions })),now)
    : [];
  const byCode = new Map(expected.map(city => [city.municipalityCode,city]));
  return json({
    ...analysis,
    territorialCoverage: municipalities.map(({ code, name, sampledMentions }) => ({
      name, ...(byCode.get(code) ?? coverage({ municipalityCode: code, expectedSourceIds: null, signals: sampledMentions }, [], end)),
    })),
    anomaly: territorialAnomaly([], end),
  }, 200, corsHeaders(request, env));
}
