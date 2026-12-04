import type {Env} from "./types";

// The separate switch permits a rollback of internal capabilities alongside individual flags.
export function productionInternal(env:Env):boolean {
  return env.APP_ENV==="production" && env.PRODUCTION_INTERNAL_ENABLED==="true" &&
    env.SHIELD_CLOUDFLARE_INGRESS==="true" && /^https:\/\/[a-z0-9.-]+$/i.test(env.WEB_ORIGIN);
}
