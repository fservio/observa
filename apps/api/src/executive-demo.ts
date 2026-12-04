import {HttpError} from "./http";
import type {Env} from "./types";

const reads=new Set([
  "/api/health","/api/auth/me","/api/dashboard","/api/reports","/api/mentions",
  "/api/municipalities","/api/cases","/api/cases/assignees","/api/incidents",
]);
const objectRead=/^\/api\/(?:(?:cases|incidents)\/[A-Za-z0-9_.:-]{1,128}|mentions\/[A-Za-z0-9_.:-]{1,128}\/(?:incident|draft))$/u;
const loopback=/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u;

export function restrictExecutiveDemo(request:Request,env:Env,path:string) {
  if(env.ENTERPRISE_DEMO!=="true")return false;
  const permittedOrigin=env.APP_ENV==="staging"&&loopback.test(env.WEB_ORIGIN)&&new URL(request.url).origin===env.WEB_ORIGIN;
  const permittedRead=(request.method==="GET"||request.method==="OPTIONS")&&(reads.has(path)||objectRead.test(path));
  const sessionChange=request.method==="POST"&&(path==="/api/auth/login"||path==="/api/auth/logout");
  if(!permittedOrigin||(!permittedRead&&!sessionChange))
    throw new HttpError(404,"Rota indisponível na demonstração executiva.","executive_demo_unavailable");
  return true;
}
