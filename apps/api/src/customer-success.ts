import {onboardingRoute} from "./onboarding/route";
import {corsHeaders,HttpError,json} from "./http";
import {productionInternal} from "./production";
import {enforceRequestRate} from "./shield/worker";
import type {AuthUser,Env} from "./types";

const roles=["platform_admin","tenant_admin","director"];
export const customerSuccessAvailable=(env:Env,user:AuthUser)=>productionInternal(env)&&roles.includes(user.role);

export async function customerSuccessRoute(request:Request,env:Env,user:AuthUser,path:string) {
  if(path!=="/api/customer-success/overview"&&!/^\/api\/customer-success\/onboarding(?:\/|$)/u.test(path))return null;
  if(!customerSuccessAvailable(env,user))throw new HttpError(404,"Acompanhamento indisponível.");
  if(path!=="/api/customer-success/overview")return onboardingRoute(request,env,user,path);
  if(request.method!=="GET")throw new HttpError(405,"O painel é de leitura.");
  await enforceRequestRate(request,env,"customer_success",40,[user.tenantId,user.id]);
  const end=new Date();
  const start=new Date(end.getTime()-30*86400000);
  const row=await env.DB.prepare(`WITH scope(tenant,begin,end) AS (VALUES (?,?,?)),
    logins AS (SELECT COUNT(*) AS events,COUNT(DISTINCT a.entity_id) AS users
      FROM audit_logs a,scope s
      WHERE a.tenant_id=s.tenant AND a.action='auth.login' AND julianday(a.created_at)>=julianday(s.begin)
        AND julianday(a.created_at)<julianday(s.end)),
    tracked AS (SELECT COUNT(*) AS total,
      COUNT(CASE WHEN status='active' THEN 1 END) AS active
      FROM sources,scope s WHERE tenant_id=s.tenant AND deleted_at IS NULL),
    runs AS (SELECT COUNT(*) AS total,COUNT(CASE WHEN status IN ('partial','failed') THEN 1 END) AS exceptions,
      MAX(finished_at) AS lastFinished FROM collection_runs r,scope s
      WHERE r.tenant_id=s.tenant AND julianday(r.created_at)>=julianday(s.begin) AND julianday(r.created_at)<julianday(s.end)),
    work AS (SELECT COUNT(*) AS open FROM cases c,scope s
      WHERE c.tenant_id=s.tenant AND c.merged_into IS NULL AND c.status IN ('open','monitoring','awaiting_information','responded'))
    SELECT logins.events AS loginEvents,logins.users AS signedInUsers,tracked.total AS sources,
      tracked.active AS activeSources,runs.total AS collectionRuns,runs.exceptions AS collectionExceptions,
      runs.lastFinished AS lastCollection,work.open AS openCases FROM logins,tracked,runs,work`)
    .bind(user.tenantId,start.toISOString(),end.toISOString()).first();
  return json({window:{from:start.toISOString(),to:end.toISOString()},metrics:row,collectionEnabled:env.COLLECTION_ENABLED==="true"},200,corsHeaders(request,env));
}
