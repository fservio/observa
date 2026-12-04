import {claimMeteredDispatch} from "../finops/dispatch";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env } from "../types";
import { resolveAIEnv } from "../ai-settings";
import { generationConfig,readPilotSettings } from "../ai-core/config";
import { OpenAIProvider } from "../ai-core/openai-provider";
import { requestDigest } from "../semantic/service";
import { copilotAccess,copilotFlags } from "./access";
import { ask,parseInput,publicError,CopilotError,type Input } from "./engine";
import { createReaders } from "./readers";
import { CopilotLedger, finishOperation, operationActive, reserveOperation } from "./ledger";

const messages:Record<string,string>={
  invalid_input:"Revise a pergunta, o modo e o município.",
  unauthenticated:"A sessão expirou. Entre novamente.",
  session_changed:"A sessão ou as permissões mudaram. Reabra a consulta.",
  forbidden:"O perfil atual não autoriza esta análise.",
  object_unavailable:"O município ou objeto está fora do escopo autorizado.",
  evidence_changed:"As evidências ou permissões mudaram. Consulte o recorte atual.",
  reservation_changed:"A reserva deixou de estar disponível para esta análise.",
  invalid_evidence:"As referências da resposta não puderam ser verificadas.",
  budget_unavailable:"Orçamento insuficiente, solicitação repetida ou limite de análises simultâneas.",
  rate_limited:"Limite temporário de consultas atingido.",
  analysis_unavailable:"Análise indisponível. Se a cobrança estiver incerta, a reserva ficará para conciliação.",
};

type EditorialRequest = { input:Input; format:string; verifyEvidence:(refs:readonly {id:string;version:string;excerpt:string}[])=>Promise<boolean>; verify:()=>Promise<unknown> };

export async function copilotRoute(request:Request,env:Env,user:AuthUser,path:string,
  audit:(action:string,id:string,metadata:Record<string,unknown>)=>Promise<void>, editorial?:EditorialRequest) {
  if(!editorial&&!path.startsWith("/api/copilot/")) return null;
  if(!copilotFlags(env).available) throw new HttpError(404,"Copilot indisponível.","copilot_disabled");
  const headers=corsHeaders(request,env);
  let id:string|undefined;
  let locked=false;
  const authorize=async()=>{
    await editorial?.verify();
    const scope=await copilotAccess(request,env);
    if (scope.user.id!==user.id || scope.user.tenantId!==user.tenantId) throw new CopilotError("session_changed",409);
    if(locked && !await operationActive(env.DB,user,id!)) throw new CopilotError("reservation_changed",409);
    return scope;
  };
  if(path==="/api/copilot/options" && request.method==="GET"){
    const {revision,modes,municipalities,preview,hybrid}=await authorize();
    return json({revision,modes,municipalities,preview,hybrid},200,headers);
  }
  if((!editorial&&path!=="/api/copilot/ask")||request.method!=="POST") throw new HttpError(405,"Método indisponível.");
  if(request.headers.get("Origin")!==env.WEB_ORIGIN) throw new HttpError(403,"Origem não autorizada.");
  await enforceRequestRate(request,env,"copilot_ask",10,[user.tenantId,user.id]);
  const raw=editorial?null:await readJson<unknown>(request);
  const started=Date.now();
  try {
    const input=editorial?.input??parseInput(raw);
    const scope=await authorize();
    if(scope.revision!==input.sessionRevision) throw new CopilotError("session_changed",409);
    if(!scope.modes.includes(input.mode)) throw new CopilotError("forbidden",403);
    if(input.municipality&&!scope.municipalities.some(city=>city.id===input.municipality))
      throw new HttpError(404,"Município indisponível no escopo autorizado.");
    if(input.useSemantic&&!scope.hybrid) throw new CopilotError("forbidden",403);
    id=await requestDigest([editorial?"editor-v1":"copilot-v1",user.tenantId,user.id,input.nonce]);
    if(!scope.preview) {
      locked=await reserveOperation(env.DB,scope.user,id);
      if(!locked) throw new CopilotError("budget_unavailable",429);
    }
    const read=createReaders(env,authorize,started,id);
    const reply=await ask({authorize,editorialFormat:editorial?.format,read:async(ctx,parameters)=>{
      const result=await read(ctx,parameters);
      if(!editorial) return result;
      const references=result.references.filter(ref=>ref.kind==="approved_fact"&&
        new TextEncoder().encode(ref.excerpt).length<=1200&&ref.excerpt.length>=8);
      return {complete:result.complete&&references.length===result.references.filter(row=>row.kind==="approved_fact").length
        && await editorial.verifyEvidence(references),
        references,evidence:result.evidence.filter(row=>references.some(ref=>ref.id===row.id))};
    },core:async(ctx)=>{
      if(ctx.tenantId!==user.tenantId||ctx.actorId!==user.id) throw new CopilotError("forbidden",403);
      const active=await authorize();
      if(active.preview||active.revision!==input.sessionRevision||!active.modes.includes(input.mode))
        throw new CopilotError("session_changed",409);
      const settings=await readPilotSettings(env,user.tenantId);
      const credentials=await resolveAIEnv(env,user.tenantId);
      if(!settings.enabled||!credentials.OPENAI_API_KEY) throw new HttpError(503,"Gateway indisponível.");
      const ledger=new CopilotLedger(env.DB,active.user,input.mode,active.sessionId);
      const provider=new OpenAIProvider(credentials.OPENAI_API_KEY);
      return {config:generationConfig(settings),provider:{
        async generate(...args:Parameters<typeof provider.generate>){
          await claimMeteredDispatch(env,active.user.tenantId,"openai",args[3]);
          return provider.generate(...args);
        },
      },ledger,id:id!,
        checkReservation:()=>ledger.checkLive(id!)};
    }},input);
    await audit("copilot.completed",id,{mode:input.mode,status:reply.status,latencyMs:Date.now()-started});
    return json(reply,200,headers);
  } catch(error) {
    const failure=publicError(error);
    if (id) await audit("copilot.failed",id,{code:failure.code,latencyMs:Date.now()-started});
    return json({error:failure.code,message:messages[failure.code]??messages.analysis_unavailable},failure.status,headers);
  } finally {
    if (locked && id) await finishOperation(env.DB,user,id).catch(()=>{});
  }
}
