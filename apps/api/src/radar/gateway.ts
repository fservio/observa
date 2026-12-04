import {claimMeteredDispatch} from "../finops/dispatch";
import { HttpError } from "../http";
import { productionInternal } from "../production";
import { fixedPolicy } from "./private-rss";
import { readBoundedJson } from "../shield/perimeter";
import type { Env } from "../types";
import { candidateUrl } from "./engine";

export const verifiedPolicy = "dns-pinned-public-https-no-redirects-robots-v1";
export function radarExecutionAllowed(env: Env) {
  const allowed = env.APP_ENV === "staging" ? env.COLLECTION_ENABLED === "true"
    : productionInternal(env) && env.RADAR_LIVE_RSS_ENABLED === "true" && env.FINOPS_METERED_EGRESS_ENABLED === "true";
  return allowed && env.RADAR_ENABLED === "true" && env.RADAR_RELEASE_APPROVED === "true" && Boolean(env.RADAR_EGRESS);
}

export class RadarGatewayError extends Error {
  constructor(public readonly retryAt: number | null) { super("O intermediário de saída Radar não concluiu a requisição."); }
}

export function retryAfter(value: string | null, now = Date.now()) {
  if (!value) return null;
  const time = /^\d{1,9}$/u.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(time) && time > now ? time : null;
}

// The public connection is exclusively the responsibility of a separately verified service.
// This Worker makes only a service-binding call to a fixed internal route.
export async function callGateway(env: Env, operation: "search" | "rss", payload: Record<string, string>, tenantId?:string) {
  if (!radarExecutionAllowed(env) || (operation === "search" && (env.APP_ENV === "production" || env.RADAR_DISCOVERY_ENABLED !== "true"))) {
    throw new HttpError(503, "Conector Radar indisponível.", "radar_gateway_unavailable");
  }
  if (operation === "rss" && candidateUrl(payload.url)?.hostname !== payload.host) {
    throw new HttpError(400, "Destino fora do host aprovado.", "radar_destination_denied");
  }
  await claimMeteredDispatch(env,tenantId??"","external_api",payload.requestId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await env.RADAR_EGRESS!.fetch("https://radar-egress.invalid/v1/" + operation, {
      method: "POST", redirect: env.APP_ENV === "production" ? "manual" : "error", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    if (response.redirected || !response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new RadarGatewayError(retryAfter(response.headers.get("Retry-After")));
    }
    if (response.headers.get("X-Radar-Access-Policy") !== (env.APP_ENV === "production" ? fixedPolicy : verifiedPolicy)) {
      await response.body?.cancel().catch(() => {});
      throw new RadarGatewayError(null);
    }
    const result=await readBoundedJson<Record<string, unknown>>(response, 128 * 1024);
    if(env.APP_ENV==="production" && result.chargedMicros!==0) throw new RadarGatewayError(null);
    return result;
  } catch (error) {
    if (error instanceof RadarGatewayError) throw error;
    throw new RadarGatewayError(null);
  } finally { clearTimeout(timer); }
}
