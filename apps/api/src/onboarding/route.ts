import {requireSession} from "../auth";
import {HttpError,corsHeaders,json,readJson} from "../http";
import {enforceRequestRate} from "../shield/worker";
import type {AuthUser,Env} from "../types";

export const checkpoints={
  scope:"Escopo da implantação",roles:"Responsáveis e substitutos",access_tests:"Testes de acesso",
  data_authorization:"Autorização para uso de dados",retention:"Retenção e saída",sources:"Fontes e permissões",
  training:"Treinamento por perfil",support:"Suporte e escalonamento",stop_drill:"Ensaio de interrupção",
  baseline_plan:"Baseline e indicadores",signed_pilot:"Referência do plano assinado",
} as const;
const reference=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,149}$/u;
const actor=`WITH actor AS (
 SELECT u.tenant_id,u.id,u.role,u.can_approve FROM sessions s JOIN users u ON s.user_id=u.id AND u.status='active'
 JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
 WHERE s.id=? AND u.id=? AND u.tenant_id=? AND datetime(s.expires_at)>CURRENT_TIMESTAMP
)`;
const latest=`, latest AS (
 SELECT e.* FROM onboarding_evidence e JOIN actor a ON a.tenant_id=e.tenant_id
 WHERE e.revision=(SELECT MAX(revision) FROM onboarding_evidence
  WHERE tenant_id=e.tenant_id AND checkpoint=e.checkpoint)
)`;

export async function onboardingRoute(request:Request,env:Env,user:AuthUser,path:string) {
  const {sessionId}=await requireSession(request,env);
  const args=[sessionId,user.id,user.tenantId] as const;
  const send=(data:unknown,status=200)=>json(data,status,corsHeaders(request,env));
  await enforceRequestRate(request,env,"onboarding",60,[user.tenantId,user.id]);
  if(request.method==="GET"&&path==="/api/customer-success/onboarding"){
    const records=await env.DB.prepare(actor+latest+` SELECT e.checkpoint,e.state,e.reference,e.revision,
      e.recorded_at AS recordedAt, (a.id<>e.author_id AND a.can_approve=1) AS independent
      FROM latest e,actor a WHERE a.role IN ('platform_admin','tenant_admin','director')`).bind(...args).all();
    return send({checkpoints,records:records.results,canSubmit:["platform_admin","tenant_admin"].includes(user.role),
      releaseAuthorized:false});
  }
  if(request.method!=="POST")throw new HttpError(405,"Método indisponível.");
  const checkpoint=path.match(/^\/api\/customer-success\/onboarding\/([a-z_]+)$/u)?.[1]??"";
  if(!Object.hasOwn(checkpoints,checkpoint))throw new HttpError(404,"Etapa indisponível.");
  const body=await readJson<{action?:string;reference?:string;revision?:number}>(request);
  if(!Number.isSafeInteger(body.revision)||body.revision!<0||body.revision===Number.MAX_SAFE_INTEGER)throw new HttpError(400,"Informe a revisão da etapa.");
  const submit=body.action==="submit";
  if(submit){
    if(!["platform_admin","tenant_admin"].includes(user.role))throw new HttpError(403,"O registro exige administração.");
    if(typeof body.reference!=="string"||!reference.test(body.reference))throw new HttpError(400,"Use um código de evidência sem URL ou dados pessoais.");
  }else if(!["accept","return"].includes(body.action??"")){
    throw new HttpError(400,"Ação indisponível.");
  }
  const result=submit
    ? await env.DB.prepare(actor+latest+` INSERT INTO onboarding_evidence(tenant_id,checkpoint,revision,state,reference,author_id,actor_id)
      SELECT a.tenant_id,?,?, 'submitted',?,a.id,a.id FROM actor a
      WHERE a.role IN ('platform_admin','tenant_admin') AND ?=COALESCE((SELECT revision FROM latest WHERE checkpoint=?),0)
      RETURNING revision`).bind(...args,checkpoint,body.revision!+1,body.reference,body.revision,checkpoint).first()
    : await env.DB.prepare(actor+latest+` INSERT INTO onboarding_evidence(tenant_id,checkpoint,revision,state,reference,author_id,actor_id)
      SELECT a.tenant_id,l.checkpoint,l.revision+1,?,l.reference,l.author_id,a.id FROM actor a JOIN latest l ON l.tenant_id=a.tenant_id
      WHERE a.role IN ('platform_admin','tenant_admin','director') AND a.can_approve=1 AND a.id<>l.author_id
        AND l.checkpoint=? AND l.revision=? AND l.state='submitted'
      RETURNING revision`).bind(...args,body.action==="accept"?"accepted":"returned",checkpoint,body.revision).first();
  if(!result)throw new HttpError(409,"A revisão mudou ou exige outro revisor autorizado.");
  return send(result,201);
}
