import {claimMeteredDispatch} from "../finops/dispatch";
import { resolveAIEnv } from "../ai-settings";
import type { AuthUser, Env } from "../types";
import { HttpError } from "../http";
import { minimizePublicMessage } from "../ai-core/source";
import { memoryEgress } from "../memory/routes";
import { embeddingConfig, policy, type SemanticTask } from "./config";
import { bytes, type Context } from "./engine";
import { Gateway } from "./gateway";
import { SemanticLedger } from "./ledger";
import { OpenAIEmbeddingProvider } from "./openai-provider";
import { MemoryRepository } from "./repository";
import { coreRetrieval, createRetrieval } from "./retrieval";

export const caller=(user:AuthUser)=>({tenantId:user.tenantId,actorId:user.id});
export async function requestDigest(input:readonly string[]) {
  const bytes=new TextEncoder().encode(JSON.stringify(input));
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}
export async function handleEmbedding<T>(operation:()=>Promise<T>):Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.message==="budget_or_duplicate")
      throw new HttpError(409,"Orçamento insuficiente ou execução já registrada.");
    throw new HttpError(502,"Provedor indisponível. Após uma tentativa de envio, a cobrança pode permanecer reservada para conciliação.");
  }
}
export async function semanticGateway(env:Env,user:AuthUser,task:SemanticTask) {
  const auth=await policy(env,user);
  if (!memoryEgress(env) || !(task==="embedding_query"?auth.queryAllowed:auth.indexAllowed))
    throw new HttpError(403,"Envio externo indisponível para este recorte.");
  const authEnv=await resolveAIEnv(env,user.tenantId);
  if (!authEnv.OPENAI_API_KEY) throw new HttpError(503,"Provedor de embeddings indisponível.");
  const {space,price}=embeddingConfig(env);
  return new Gateway(new OpenAIEmbeddingProvider(authEnv.OPENAI_API_KEY),new SemanticLedger(env.DB,user,task,space),
    {enabled:true,space,usdPerMillion:price,dailyMicroUsd:auth.budget},Date.now,
    (ctx,id)=>claimMeteredDispatch(env,ctx.tenantId,"embedding",id));
}
export function semanticQuery(env:Env,user:AuthUser,repo:MemoryRepository,nonce:string,requireComplete:boolean,
  checkSession:()=>Promise<AuthUser>,scope:"local"|"ai") {
  return {async embed(ctx:Context,query:string) {
    if (ctx.actorId!==user.id || ctx.tenantId!==user.tenantId) throw new HttpError(403,"Sessão inválida.");
    const text=minimizePublicMessage(query);
    if (!text || bytes(text)>2000) throw new HttpError(400,"A consulta minimizada precisa de termos pesquisáveis.");
    const gateway=await semanticGateway(env,user,"embedding_query");
    const id=await requestDigest([user.tenantId,user.id,"embedding_query",nonce]);
    async function canSend() {
      const active=await checkSession();
      if (active.id!==user.id || active.tenantId!==user.tenantId || !memoryEgress(env) || !(await policy(env,active)).queryAllowed)
        throw new HttpError(409,"A permissão de envio mudou.");
      const current=await repo.candidates(ctx,query,scope,Date.now());
      if (!current.rows.some(row=>row.vector) || (requireComplete && (!current.complete || current.rows.some(row=>!row.vector))))
        throw new HttpError(409,"Cobertura vetorial insuficiente para esta consulta.");
    }
    await canSend();
    return handleEmbedding(()=>gateway.embed(ctx,text,id,true,canSend));
  }};
}

export function searchHybrid(env:Env,user:AuthUser,city:string|null,nonce:string,checkSession:()=>Promise<AuthUser>) {
  const {space}=embeddingConfig(env), repo=new MemoryRepository(env.DB,user,space,city);
  const retrieval=createRetrieval(repo,space,semanticQuery(env,user,repo,nonce,false,checkSession,"local"),Date.now,true);
  return {get:retrieval.searchDetailed,repo};
}

export function semanticCore(env:Env,user:AuthUser,nonce:string,checkSession:()=>Promise<AuthUser>,city:string|null=null) {
  const {space}=embeddingConfig(env), repo=new MemoryRepository(env.DB,user,space,city);
  return coreRetrieval(repo,space,semanticQuery(env,user,repo,nonce,true,checkSession,"ai"));
}
