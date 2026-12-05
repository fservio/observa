import {meteredEnvironment} from "../finops/dispatch";
import type { UserRole, AuthUser, Env } from "../types";
import { requireSession } from "../auth";
import { HttpError } from "../http";
import { activeGrants } from "../atlas/repository";
import { atlasAvailable } from "../atlas/routes";
import { memoryAvailable, memoryEgress } from "../memory/routes";
import { policy as semanticPolicy } from "../semantic/config";
import { requestDigest } from "../semantic/service";
import { access, current } from "../memory/documents";
import type { Mode } from "./engine";

const roles:Record<Mode,readonly UserRole[]> = {
  executive:["platform_admin","tenant_admin","director"],
  crisis:["platform_admin","tenant_admin","operator","technician"],
  territory:["platform_admin","tenant_admin","director","operator","technician"],
  knowledge:["platform_admin","tenant_admin","director","operator","technician"],
  editorial:["platform_admin","tenant_admin","operator"],
};
export const allowedModes = (user:AuthUser) => (Object.keys(roles) as Mode[]).filter(mode=>roles[mode].includes(user.role));
export function copilotFlags(env:Env) {
  const preview=env.APP_ENV==="staging" && env.COPILOT_PREVIEW_ENABLED==="true" &&
    /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
  const released=meteredEnvironment(env) && env.COPILOT_PREVIEW_ENABLED!=="true" && env.COPILOT_ENABLED==="true" &&
    env.COPILOT_RELEASE_APPROVED==="true" && env.COPILOT_AI_EGRESS_ENABLED==="true" && env.AI_CORE_ENABLED==="true";
  return { available:preview||released, preview, released };
}

export async function copilotAccess(request:Request,env:Env) {
  const features=copilotFlags(env);
  if (!features.available) throw new HttpError(404,"Copilot indisponível.","copilot_disabled");
  const { user,sessionId }=await requireSession(request,env);
  const now=Date.now();
  const authored=allowedModes(user);
  const [rules,grants,library,hybrid]=await Promise.all([
    env.DB.prepare(`SELECT p.mode,p.approval_reference AS approval
      FROM copilot_mode_policy p JOIN ai_core_tenant_settings s ON s.tenant_id=p.tenant_id AND s.enabled=1
      WHERE p.tenant_id=? AND p.allow_egress=1 ORDER BY p.mode`).bind(user.tenantId).all<{mode:Mode;approval:string}>(),
    atlasAvailable(env)?activeGrants(env,user,now):Promise.resolve([]),
    memoryAvailable(env)?env.DB.prepare(`SELECT d.id,d.revision,v.id AS version,v.egress
      FROM memory_documents d JOIN memory_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id
      WHERE d.tenant_id=? AND ${current} AND ${access} ORDER BY d.id LIMIT 201`)
      .bind(user.tenantId,now,now,now,user.id,now).all():Promise.resolve({results:[]}),
    features.released && memoryEgress(env)?semanticPolicy(env,user).then(p=>p.queryAllowed):Promise.resolve(false),
  ]);
  const reportAccess=["platform_admin","tenant_admin","operator"].includes(user.role);
  const documentAccess=features.preview?memoryAvailable(env):memoryEgress(env);
  const modes=authored.filter(mode=>(features.preview||rules.results.some(rule=>rule.mode===mode)) &&
    (mode==="knowledge"?(reportAccess||documentAccess):atlasAvailable(env)));
  const municipalities=grants.length ? (await env.DB.prepare(`SELECT ibge_code AS id,name FROM municipalities
    WHERE ibge_code IN (SELECT value FROM json_each(?)) ORDER BY name,ibge_code`)
    .bind(JSON.stringify(grants.map(row=>row.code))).all<{id:string;name:string}>()).results : [];
  const revision=await requestDigest(["copilot-ui-v1",sessionId,JSON.stringify([user.id,user.tenantId,user.role,modes,features.preview,
    rules.results,grants,library.results,hybrid])]);
  return {user,sessionId,ctx:{actorId:user.id,tenantId:user.tenantId},modes,revision,municipalities,preview:features.preview,
    hasDocuments:documentAccess && library.results.length>0,reportAccess,
    hybrid:hybrid && library.results.length>0 && modes.includes("knowledge")};
}
