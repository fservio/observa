import { requireSession } from "../auth";
import { HttpError,corsHeaders,json } from "../http";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser,Env } from "../types";
import { available,metrics,options,outlook } from "./repository";
import type { Metric } from "./engine";

export async function forecastRoute(request:Request,env:Env,user:AuthUser,path:string) {
  if(!path.startsWith("/api/forecast/")) return null;
  if(!available(env)) throw new HttpError(404,"Forecast indisponível.");
  if(request.method!=="GET") throw new HttpError(405,"O Forecast é somente leitura.");
  const route=path.slice("/api/forecast/".length);
  if(!["options","outlook"].includes(route)) throw new HttpError(404,"Rota indisponível.");
  const identity=await requireSession(request,env);
  if(identity.user.id!==user.id||identity.user.tenantId!==user.tenantId) throw new HttpError(409,"A sessão mudou.");
  const send=(value:unknown)=>json(value,200,corsHeaders(request,env));
  await enforceRequestRate(request,env,"forecast_read",40,[user.tenantId,user.id]);
  const query=new URL(request.url).searchParams;
  if(route==="options"){
    if(query.size) throw new HttpError(400,"Consulta inválida.");
    return send({options:await options(env,identity)});
  }
  const city=query.get("city")??"", metric=query.get("metric")??"";
  if(query.size!==2||!/^22\d{5}$/u.test(city)||!Object.hasOwn(metrics,metric)) throw new HttpError(400,"Informe município e indicador.");
  try {
    return send(await outlook(env,identity,city,metric as Metric));
  } catch(error) {
    if(error instanceof Error&&error.message==="forbidden") throw new HttpError(404,"Série indisponível no escopo autorizado.");
    throw error;
  }
}
