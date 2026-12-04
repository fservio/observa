import {requireSession} from "../auth";
import {corsHeaders,HttpError,json,readJson} from "../http";
import {enforceRequestRate} from "../shield/worker";
import {sha256Text} from "../memory/engine";
import {radarAvailable} from "../radar/routes";
import {atlasAvailable} from "../atlas/routes";
import {copilotFlags} from "../copilot/access";
import {editorAvailable} from "../editor/route";
import {available as responseAvailable} from "../response/repository";
import {atlasWindow,territorialRelations,activeGrants} from "../atlas/repository";
import type {AuthUser,Env} from "../types";
import {available,InstitutionalRepository,writable} from "./repository";
import {id,parse,time} from "./engine";
import {cityPattern,noncePattern,parseEntry} from "./entries";
import {execute} from "./service";
import candidates from "./source-candidates.json";

const day=86400000;
const writeErrors=new Set(["conflict","invalid_state","invalid_transition","conflict_or_revoked"]);
function errorResponse(error:unknown):never {
  if(error instanceof HttpError)throw error;
  if(error instanceof Error){
    if(writeErrors.has(error.message))throw new HttpError(409,"O registro, o responsável ou a evidência mudou. Atualize e tente novamente.");
    if(["not_found","forbidden"].includes(error.message))throw new HttpError(404,"Registro, referência ou responsável indisponível.");
    if(error.message.startsWith("invalid_")||error.message==="missing_publication"||error.message==="self_relation")
      throw new HttpError(400,"Confira as datas, campos e referências do registro.");
  }
  throw error;
}
export async function institutionalRoute(request:Request,env:Env,user:AuthUser,path:string){
  if(!path.startsWith("/api/institutional/"))return null;
  if(!available(env))throw new HttpError(404,"Inteligência institucional indisponível.");
  const auth=await requireSession(request,env);
  if(auth.user.id!==user.id||auth.user.tenantId!==user.tenantId)throw new HttpError(404,"Sessão indisponível.");
  const post=request.method==="POST",get=request.method==="GET";
  if(!post&&!get)throw new HttpError(405,"Método indisponível.");
  await enforceRequestRate(request,env,post?"institutional_write":"institutional_read",post?35:100,[user.tenantId,user.id]);
  const send=(body:unknown,status=200)=>json(body,status,corsHeaders(request,env));
  const query=new URL(request.url).searchParams;
  if(path==="/api/institutional/cities"&&get&&query.size===0)
    return send({cities:await new InstitutionalRepository(env,auth,"").cities()});
  const match=path.match(/^\/api\/institutional\/(22\d{5})(?:\/(context|records|commitments)(?:\/([^/]+))?)?$/u);
  if(!match||!cityPattern.test(match[1]))throw new HttpError(404,"Município indisponível.");
  const [,city,group,recordId]=match;
  if(recordId&&!id(recordId))throw new HttpError(404,"Registro indisponível.");
  const repo=new InstitutionalRepository(env,auth,city);
  const access=await repo.access();
  if(!access)throw new HttpError(404,"Município indisponível.");
  const now=Date.now();

  if(get&&!group){
    if([...query.keys()].some(key=>key!=="from"&&key!=="to")||query.getAll("from").length>1||query.getAll("to").length>1)
      throw new HttpError(400,"Período inválido.");
    const from=Number(query.get("from")??now-30*day),to=Number(query.get("to")??now+90*day);
    if(!time(from)||!time(to)||to<=from||to-from>366*day)throw new HttpError(400,"Período inválido.");
    const [data,options]=await Promise.all([repo.directory(from,to,now),repo.options(access.manage)]);
    if(!await repo.access())throw new HttpError(404,"Município indisponível.");
    return send({...data,...options,truncated:data.truncated||options.truncated,asOf:now,write:writable(env),
      manage:access.manage,from,to});
  }

  if(get&&group==="context"&&!recordId&&query.size===0){
    const [grant]=await activeGrants(env,user,now,city);
    if(!grant)throw new HttpError(404,"Município indisponível.");
    const [linked,relations]=await Promise.all([
      repo.context(responseAvailable(env),env.SENTINEL_ENABLED==="true"),
      territorialRelations(env,user,{code:city,historyFrom:grant.historyFrom},atlasWindow(7,now)),
    ]);
    if(!await repo.access())throw new HttpError(404,"Município indisponível.");
    return send({sources:candidates,linked,relations,radar:radarAvailable(env,user),atlas:atlasAvailable(env),
      copilot:copilotFlags(env).available,editor:editorAvailable(env)});
  }

  if((group!=="records"&&group!=="commitments")||!recordId)throw new HttpError(404,"Registro indisponível.");
  if(get){
    const ceiling=group==="records"?251:1001;
    const before=Number(query.get("before")??ceiling);
    if(query.size>1||query.size===1&&!query.has("before")||!Number.isSafeInteger(before)||before<1||before>ceiling)
      throw new HttpError(400,"Página inválida.");
    const history=group==="records"?await repo.entryHistory(recordId,before):await repo.commitmentLog(recordId,before);
    if(!history.items.length&&before===ceiling)throw new HttpError(404,"Registro indisponível.");
    return send(history);
  }
  if(query.size!==0)throw new HttpError(400,"Consulta inválida.");
  if(!writable(env))throw new HttpError(409,"A escrita está desabilitada nesta instalação.");
  if(group==="records"&&!access.manage)throw new HttpError(404,"Registro indisponível.");
  const body=await readJson<{expected:number;nonce:string;command:unknown}>(request);
  if(!body||typeof body.nonce!=="string"||!noncePattern.test(body.nonce)||!Number.isSafeInteger(body.expected)||body.expected<0||
    body.expected>=(group==="records"?250:1000))throw new HttpError(400,"Informe uma revisão e uma chave válidas.");
  const kind=group==="records"?"record":"commitment";
  try{
    let raw=body.command;
    if(kind==="commitment"){
      if(raw&&typeof raw==="object"&&"kind" in raw&&raw.kind==="create"&&"record" in raw&&raw.record&&typeof raw.record==="object")
        raw={kind:"create",record:{...raw.record,id:recordId,tenantId:user.tenantId}};
      raw=parse(raw);
    }
    const digest=await sha256Text(JSON.stringify([city,group,recordId,body.expected,raw]));
    const commands=new InstitutionalRepository(env,auth,city,{nonce:body.nonce,digest});
    const existing=await commands.receipt(recordId,kind);
    if(existing)return send(existing);
    try{
      const revision=body.expected+1;
      if(kind==="record"){
        const entry=parseEntry(raw,{tenantId:user.tenantId,id:recordId,city,revision,now});
        if(!await commands.saveEntry(recordId,revision,entry))throw new Error("conflict_or_revoked");
      }else await execute(commands,commands.actor,recordId,body.expected,raw,true,()=>Date.now());
      return send({revision},201);
    }catch(error){
      const recovered=await commands.receipt(recordId,kind);
      if(recovered)return send(recovered);
      errorResponse(error);
    }
  }catch(error){errorResponse(error);}
}
