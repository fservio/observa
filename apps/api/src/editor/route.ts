import {productionInternal} from "../production";
import { requireSession } from "../auth";
import { copilotAccess, copilotFlags } from "../copilot/access";
import { parseInput, type Reply } from "../copilot/engine";
import { copilotRoute } from "../copilot/route";
import { HttpError, corsHeaders, json, readJson } from "../http";
import { requestDigest } from "../semantic/service";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env } from "../types";
import { EditorialError, parseRefs } from "./engine";
import { EditorRepository } from "./repository";

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const preview=(env:Env)=>env.APP_ENV==="staging"&&env.EDITOR_PREVIEW_ENABLED==="true"&&
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
export const editorAvailable=(env:Env)=>preview(env)||(env.EDITOR_PREVIEW_ENABLED!=="true"&&(env.APP_ENV==="staging"||productionInternal(env))&&
  env.EDITOR_ENABLED==="true"&&env.EDITOR_RELEASE_APPROVED==="true");
const generationAvailable=(env:Env)=>!preview(env)&&env.EDITOR_AI_EGRESS_ENABLED==="true"&&copilotFlags(env).released;

const descriptions={
  nota:"nota institucional",release:"release",servico:"aviso de serviço",imprensa:"resposta à imprensa",qa:"perguntas e respostas",
  porta_voz:"orientação a porta-voz",interno:"comunicado interno",crise:"comunicado de crise",
};
function excerpt(text:string) {
  const bytes=new TextEncoder().encode(text);
  return bytes.length<=1200?text:new TextDecoder().decode(bytes.subarray(0,1200),{stream:true});
}
const errors:Record<string,[number,string]>={
  no_evidence:[422,"Inclua evidências na minuta."],
  no_operational_evidence:[422,"A aprovação exige referência a uma mensagem operacional vigente."],
  stale_or_missing_evidence:[409,"A fonte mudou, expirou ou está fora do seu acesso."],
  self_approval:[403,"O autor não pode revisar a própria minuta."],
  review_incomplete:[422,"Conclua todos os itens do checklist antes de aprovar."],
  revision_changed:[409,"Outra versão está em revisão. Recarregue a minuta."],
};

export async function editorRoute(request:Request,env:Env,user:AuthUser,path:string,
  audit:(action:string,id:string,metadata:Record<string,unknown>)=>Promise<void>) {
  if(!path.startsWith("/api/editor/")) return null;
  if(!editorAvailable(env)) throw new HttpError(404,"Editor indisponível.");
  const session=await requireSession(request,env);
  if(user.id!==session.user.id||user.tenantId!==session.user.tenantId) throw new HttpError(409,"A sessão mudou.");
  const repo=new EditorRepository(env.DB,session);
  const revision=await requestDigest(["editor-ui-v1",session.sessionId,user.id,user.tenantId,session.user.role,String(session.user.canApprove)]);
  const send=(data:unknown,status=200)=>json(data,status,corsHeaders(request,env));

  if(request.method==="GET"&&path==="/api/editor/options") {
    const capabilities=await repo.capabilities();
    const scope=generationAvailable(env)&&capabilities.canEdit?await copilotAccess(request,env):null;
    return send({...capabilities,revision,preview:preview(env),
      municipalities:scope?.modes.includes("editorial")?scope.municipalities:[]});
  }

  if(request.headers.get("X-Observa-Editor-Revision")!==revision)
    throw new HttpError(409,"A sessão ou as permissões mudaram. Reabra o Editor.","editor_session_changed");
  if(request.method==="POST") await enforceRequestRate(request,env,"editor_write",45,[user.tenantId,user.id]);
  try {
    if(path==="/api/editor/drafts") {
      if(request.method==="GET") {
        const rows=await repo.list();
        return send({drafts:rows.slice(0,100),truncated:rows.length>100});
      }
      if(request.method==="POST") {
        const {reviewerId,nonce,...draft}=await readJson<{reviewerId?:string|null;nonce:string;format:unknown;title:unknown}>(request);
        if(!uuid.test(nonce)||(reviewerId!=null&&(typeof reviewerId!=="string"||!reviewerId)))
          throw new EditorialError("invalid_draft");
        return send(await repo.create(draft,reviewerId??null,nonce),201);
      }
    }
    if(path==="/api/editor/sources"&&request.method==="POST") {
      const {term}=await readJson<{term?:string}>(request);
      if(typeof term!=="string"||term.trim().length<2) throw new EditorialError("invalid_search");
      const rows=await repo.sources(term.trim());
      return send({sources:rows.map(({tenantId,text,...source})=>({...source,text:excerpt(text)}))});
    }
    const match=path.match(/^\/api\/editor\/drafts\/([^/]+)(?:\/(revisions|decision|generation|reviewer|seal))?$/u);
    if(!match||!uuid.test(match[1])) throw new HttpError(404,"Minuta indisponível.");
    const [,id,action]=match;
    if(!action&&request.method==="GET") return send(await repo.detail(id));
    if(request.method!=="POST") throw new HttpError(405,"Método indisponível.");
    if(action==="reviewer") {
      const {reviewerId}=await readJson<{reviewerId?:string}>(request);
      if(typeof reviewerId!=="string"||!reviewerId) throw new EditorialError("invalid_draft");
      return send(await repo.assignReviewer(id,reviewerId));
    }
    if(action==="revisions") return send(await repo.saveHuman(id,await readJson(request)),201);
    if(action==="decision") return send(await repo.decide(id,await readJson(request)),201);
    if(action==="seal") { await readJson(request); return send(await repo.seal(id)); }
    if(action==="generation") {
      if(!generationAvailable(env)) throw new HttpError(404,"Geração editorial indisponível.");
      const {expectedRevision,municipality,nonce}=await readJson<{expectedRevision:number;municipality:string;nonce:string}>(request);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0) throw new EditorialError("invalid_revision");
      const draft=await repo.assertWritable(id,expectedRevision);
      const scope=await copilotAccess(request,env);
      const input=parseInput({mode:"editorial",question:"Preparar minuta de "+descriptions[draft.format],
        municipality,nonce,sessionRevision:scope.revision});
      const response=await copilotRoute(request,env,user,path,audit,{input,format:descriptions[draft.format],
        verify:()=>repo.assertWritable(id,expectedRevision),
        verifyEvidence:async refs=>{
          const rows=await repo.sources("",refs.map(ref=>({id:ref.id,version:ref.version,quote:ref.excerpt})));
          return refs.every(ref=>rows.some(row=>row.kind==="approved_fact"&&row.id===ref.id&&
            row.version===ref.version&&row.text===ref.excerpt));
        }});
      if(!response) throw new HttpError(503,"Gateway indisponível.");
      if(!response.ok) return response;
      const reply=await response.json() as Reply;
      if(reply.status!=="answered") throw new HttpError(422,"Não há evidência operacional suficiente para gerar a minuta.");
      const context=parseRefs(reply.references.map(ref=>({id:ref.id,version:ref.version,quote:ref.excerpt})));
      return send(await repo.saveAI(id,expectedRevision,reply.result,context),201);
    }
    throw new HttpError(405,"Método indisponível.");
  } catch(error) {
    if(error instanceof EditorialError) {
      const [status,message]=errors[error.code]??[400,"Revise os campos e referências da minuta."];
      throw new HttpError(status,message,error.code);
    }
    throw error;
  }
}
