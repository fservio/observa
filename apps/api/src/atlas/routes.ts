import { dashboardFilters } from "../dashboard-filters";
import {productionInternal} from "../production";
import { corsHeaders, HttpError, json } from "../http";
import type { AuthUser, Env } from "../types";
import { resolveMunicipality } from "./engine";
import { atlasWindow, catalogFor, municipality, overview } from "./repository";

export function atlasAvailable(env:Env) {
  if (env.ATLAS_PREVIEW_ENABLED==="true")
    return env.APP_ENV==="staging" && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
  return (env.APP_ENV==="staging"||productionInternal(env)) && env.ATLAS_ENABLED==="true" && env.ATLAS_RELEASE_APPROVED==="true";
}
export async function atlasRoute(request:Request,env:Env,user:AuthUser,path:string) {
  if (!path.startsWith("/api/atlas/")) return null;
  if (!atlasAvailable(env) || request.method!=="GET") throw new HttpError(404,"Atlas indisponível.");
  const url=new URL(request.url), params=url.searchParams;
  const code=/^\/api\/atlas\/municipalities\/(22\d{5})$/u.exec(path)?.[1];
  const lookup=path==="/api/atlas/lookup";
  if (!lookup && !code && path!=="/api/atlas/overview") throw new HttpError(404,"Rota Atlas indisponível.");
  const basis=params.get("basis");
  const linked=basis==="executive";
  const live=basis==="live";
  const allowed=lookup?["q"]:linked?["days","basis","asOf","channel","territory","category"]:live?["days","basis"]:["days"];
  if ([...params.keys()].some(key=>!allowed.includes(key)||params.getAll(key).length>1))
    throw new HttpError(400,"Parâmetro Atlas não reconhecido.");
  const days=params.get("days")??"30";
  if (!(linked?["7","30","90","180","365"]:["7","30","90"]).includes(days))
    throw new HttpError(400,"Período Atlas indisponível.");
  const now=Date.now();
  const asOf=linked?Date.parse(params.get("asOf")??""):now;
  if (!Number.isFinite(asOf)||asOf>now) throw new HttpError(400,"Horário da Visão Executiva inválido.");
  const q=params.get("q")??"";
  if (q.length>160) throw new HttpError(400,"Consulta municipal muito longa.");
  const selection=linked||live?dashboardFilters({
    channel:params.get("channel")??undefined, territory:params.get("territory")??undefined,
    category:params.get("category")??undefined,
  }):undefined;
  const c=await catalogFor(env);
  const headers=corsHeaders(request,env);
  if (lookup) return json(resolveMunicipality(c,q),200,headers);
  const window=linked||live?{startMs:asOf-Number(days)*86_400_000,endMs:asOf}:atlasWindow(Number(days),now);
  return json(code ? await municipality(env,user,c,code,window,now,selection) : await overview(env,user,c,window,now,selection),200,headers);
}
