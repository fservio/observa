import {meteredEnvironment} from "../finops/dispatch";
import { publicReportForMention, searchPublicReports } from "../ai-core/source";
import { requireRole, requireUser } from "../auth";
import { atlasAvailable } from "../atlas/routes";
import { activeGrants } from "../atlas/repository";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { memoryAvailable,memoryEgress } from "../memory/routes";
import { context, audit } from "../memory/documents";
import { searchMemory } from "../memory/repository";
import { radarAvailable } from "../radar/routes";
import { buildQueries,type Topic } from "../radar/engine";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env } from "../types";
import { embeddingConfig, flags,policy } from "./config";
import { assertQuery, bytes, hybrid, ident } from "./engine";
import { embeddingUsage,reconcileEmbedding } from "./ledger";
import { MemoryRepository,type Record as MemoryRecord } from "./repository";
import { handleEmbedding,requestDigest,searchHybrid,semanticGateway } from "./service";

export const semanticAvailable=(env:Env)=>flags(env).available && memoryAvailable(env);
const noncePattern=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu;
const topics=["supply","billing","sewage","works","quality"];
function metadata(row:MemoryRecord) {
  return {chunkId:row.id.slice("memory:".length),documentId:row.documentId,title:row.title,locator:row.locator,
    versionId:row.version,version:row.versionNo,validUntil:row.validUntil,indexed:row.indexed};
}
async function cityScope(env:Env,user:AuthUser,code:unknown) {
  if (code === undefined || code === null || code==="") return null;
  if (typeof code!=="string" || !/^22\d{5}$/u.test(code)) throw new HttpError(400,"Informe um código IBGE válido do Piauí.");
  if (!atlasAvailable(env) || !(await activeGrants(env,user,Date.now(),code)).length)
    throw new HttpError(404,"Recorte territorial indisponível.");
  return code;
}
function nonce(input:unknown) {
  if (typeof input!=="string" || !noncePattern.test(input)) throw new HttpError(400,"Identificador de execução inválido.");
  return input.toLowerCase();
}

export async function semanticRoute(request:Request,env:Env,user:AuthUser,path:string) {
  if (!path.startsWith("/api/semantic/")) return null;
  if (!meteredEnvironment(env)) throw new HttpError(404,"Semantic indisponível.");
  const send=(body:unknown)=>json(body,200,corsHeaders(request,env));
  const checkSession=async()=>{
    const active=await requireUser(request,env);
    if (active.id!==user.id||active.tenantId!==user.tenantId) throw new HttpError(403,"A sessão mudou.");
    return active;
  };
  if (path==="/api/semantic/reconcile" && request.method==="POST") {
    requireRole(user,["platform_admin"]);
    const input=await readJson<{requestId?:string;amount?:number;reference?:string}>(request);
    const result=await reconcileEmbedding(env.DB,user,input.requestId??"",input.amount!,input.reference??"");
    await audit(env,user,"semantic.reconciled",input.requestId!,{amount:input.amount}).run();
    return send(result);
  }
  if (path==="/api/semantic/usage" && request.method==="GET") {
    requireRole(user,["platform_admin","tenant_admin"]);
    return send(await embeddingUsage(env.DB,user.tenantId));
  }
  if (path==="/api/semantic/mentions" && request.method==="POST") {
    requireRole(user,["platform_admin","tenant_admin","operator"]);
    await enforceRequestRate(request,env,"semantic_search",30,[user.tenantId,user.id]);
    const input=await readJson<{query?:unknown;municipalityCode?:unknown}>(request);
    if (typeof input.query!=="string" || !input.query.trim() || bytes(input.query)>1600)
      throw new HttpError(400,"Informe o assunto ou o município.");
    const city=await cityScope(env,user,input.municipalityCode);
    const data=await searchPublicReports(env,user,input.query,city);
    await checkSession();
    return send(data);
  }
  const selected=path.match(/^\/api\/semantic\/mentions\/([A-Za-z0-9_.:-]{1,128})$/u);
  if (selected && request.method==="GET") {
    requireRole(user,["platform_admin","tenant_admin","operator"]);
    const report=await publicReportForMention(env,user,selected[1]);
    if (!report) throw new HttpError(404,"A menção está indisponível.");
    return send({id:selected[1],title:report.title,municipality:report.municipality});
  }
  if (!semanticAvailable(env)) throw new HttpError(404,"Semantic indisponível.");
  const {space}=embeddingConfig(env);
  const ctx=context(user);
  const url=new URL(request.url);
  const checkParams=(keys:string[])=>{
    if ([...url.searchParams.keys()].some(key=>!keys.includes(key) || url.searchParams.getAll(key).length!==1))
      throw new HttpError(400,"Parâmetro de consulta desconhecido.");
  };

  if (path==="/api/semantic/status" && request.method==="GET") {
    checkParams(["municipalityCode"]);
    const city=await cityScope(env,user,url.searchParams.get("municipalityCode"));
    const auth=await policy(env,user);
    const repo=new MemoryRepository(env.DB,user,space,city,false);
    const {rows,complete}=await repo.candidates(ctx,"","local",Date.now());
    return send({space,canIndex:memoryEgress(env)&&auth.indexAllowed,canHybrid:memoryEgress(env)&&auth.queryAllowed,
      // This is the currently authorized corpus, which can be larger than the engine's bounded window.
      candidateCount:rows.length,complete,indexed:rows.filter(x=>x.indexed).length,
      samples:rows.map(row=>({...metadata(row),eligibleForIndex:auth.indexAllowed && row.egress && row.kind==="institutional_reference"}))});
  }
  if (path==="/api/semantic/radar-context" && request.method==="GET") {
    checkParams(["municipalityCode","topic"]);
    if (!radarAvailable(env,user)) throw new HttpError(404,"Radar indisponível.");
    const code=await cityScope(env,user,url.searchParams.get("municipalityCode"));
    const topic=url.searchParams.get("topic");
    if (!code || !topic || !topics.includes(topic)) throw new HttpError(400,"Selecione município e tema do catálogo.");
    const city=await env.DB.prepare("SELECT name FROM municipalities WHERE ibge_code=?").bind(code).first<{name:string}>();
    if (!city) throw new HttpError(404,"Município fora do catálogo.");
    return send({municipalityCode:code,queries:buildQueries({code,name:city.name},[topic as Topic]),executed:false});
  }
  if (path==="/api/semantic/index" && request.method==="POST") {
    requireRole(user,["platform_admin"]);
    await enforceRequestRate(request,env,"semantic_index",12,[user.tenantId,user.id]);
    const input=await readJson<{chunkId?:string;nonce?:string}>(request);
    if (!ident(input.chunkId)) throw new HttpError(400,"Trecho inválido.");
    nonce(input.nonce);
    const repo=new MemoryRepository(env.DB,user,space,null,false);
    const gateway=await semanticGateway(env,user,"embedding_index");
    const target=await repo.indexTarget(ctx,input.chunkId,Date.now());
    if (!target) throw new HttpError(404,"Trecho indisponível para indexação.");
    if (target.cached) return send({state:"cached"});
    const requestId=await requestDigest([user.tenantId,"embedding_index",target.key]);
    async function canSend() {
      const active=await checkSession();
      const latest=await repo.indexTarget(ctx,input.chunkId!,Date.now());
      if (!memoryEgress(env) || !(await policy(env,active)).indexAllowed || latest?.key!==target!.key)
        throw new HttpError(409,"A evidência ou a autorização mudou durante a indexação.");
      if (latest.cached) throw new HttpError(409,"O trecho já foi indexado.");
    }
    const result=await handleEmbedding(()=>gateway.embed(ctx,target.text,requestId,true,canSend));
    await canSend();
    if (!await repo.store(ctx,target,result.values,Date.now())) throw new HttpError(409,"Trecho revogado durante a indexação.");
    await audit(env,user,"semantic.indexed",target.id,{version:target.version,revision:space.revision}).run();
    return send({state:"indexed"});
  }
  if (path==="/api/semantic/search" && request.method==="POST") {
    await enforceRequestRate(request,env,"semantic_search",30,[user.tenantId,user.id]);
    const input=await readJson<{query?:string;mode?:string;municipalityCode?:string;nonce?:string}>(request);
    if (typeof input.query!=="string" || !input.query.trim() || bytes(input.query)>2000 ||
         !["lexical","hybrid"].includes(input.mode??"")) throw new HttpError(400,"Informe a consulta e o modo de recuperação.");
    const query=input.query;
    assertQuery(query);
    const city=await cityScope(env,user,input.municipalityCode);
    if (input.mode==="lexical" && !city) {
      try {
        const rows=await searchMemory(env.DB,ctx,query,"local");
        await audit(env,user,"semantic.searched","library",{mode:"lexical",returned:rows.length}).run();
        return send({mode:"lexical",complete:true,coverage:null,results:rows.map(row=>({
          chunkId:row.chunkId,documentId:row.documentId,versionId:row.versionId,title:row.title,locator:row.locator,text:row.text,
          validUntil:row.validUntil,lexicalRank:null,semanticRank:null}))});
      } catch (error) {
        if (error instanceof Error && error.message==="candidate_limit_refine_query")
          throw new HttpError(422,"A busca lexical excedeu o limite. Substitua termos comuns por termos específicos.");
        throw error;
      }
    }
    const repo=new MemoryRepository(env.DB,user,space,city,input.mode==="hybrid");
    if (input.mode==="hybrid" && !(await policy(env,user)).queryAllowed)
      throw new HttpError(403,"Busca híbrida indisponível para esta organização.");
    const read=async()=>{
      const now=Date.now();
      if (input.mode==="hybrid") return searchHybrid(env,user,city,nonce(input.nonce),checkSession).get(ctx,query,"local");
      const listing=await repo.candidates(ctx,query,"local",now);
      return hybrid(ctx,query,null,space,listing.rows,"local",now,{complete:listing.complete});
    };
    const report=await read();
    await checkSession();
    if (input.mode==="hybrid" && (!memoryEgress(env) || !(await policy(env,user)).queryAllowed))
      throw new HttpError(409,"A autorização de envio mudou durante a consulta.");
    const fresh=await repo.candidates(ctx,query,"local",Date.now());
    const latest=new Map(fresh.rows.map(row=>[row.id,row]));
    const ranked=report.results.map(({candidate,lexicalRank,semanticRank})=>{
      const current=latest.get(candidate.id);
      if (!current || current.version!==candidate.version || candidate.text!==current.text ||
          (candidate.vector && !current.indexed)) throw new HttpError(409,"Uma evidência mudou durante a busca. Faça outra consulta.");
      return {...metadata(current),text:current.text,lexicalRank,semanticRank};
    });
    await audit(env,user,"semantic.searched","library",{mode:report.mode,returned:ranked.length,territorial:!!city}).run();
    return send({mode:report.mode,complete:report.complete && fresh.complete,coverage:report.vectorCoverage,
      omitted:report.omittedMatches,results:ranked});
  }
  throw new HttpError(404,"Rota Semantic indisponível.");
}
