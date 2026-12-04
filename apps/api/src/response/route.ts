import {requireSession} from "../auth";
import {HttpError,corsHeaders,json,readJson} from "../http";
import {enforceRequestRate} from "../shield/worker";
import {sha256Text} from "../memory/engine";
import {territorialRelations,atlasWindow,activeGrants} from "../atlas/repository";
import {available as forecastAvailable,outlook,options as forecastOptions} from "../forecast/repository";
import {available as voiceAvailable} from "../voice/access";
import {copilotFlags} from "../copilot/access";
import {execute,readRoom} from "./service";
import {parse,ResponseError,sla,validId} from "./engine";
import {available,preview,writable,D1Response,type Session} from "./repository";
import type {AuthUser,Env} from "../types";

const nonce=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function translate(cause:unknown):never {
  if(cause instanceof ResponseError){
    if(cause.code==="disabled") throw new HttpError(404,"Response indisponível.");
    if(["forbidden","not_found"].includes(cause.code)) throw new HttpError(404,"Sala ou incidente indisponível.");
    const messages:Record<string,string>={
      guard_failed:"Responsável, versão ou evidência indisponível. Confira a vigência e a autorização.",
      open_tasks_or_state:"Conclua ou cancele as tarefas pendentes antes de solicitar o encerramento.",
      independent_approval_required:"O encerramento requer pessoa aprovadora diferente de quem solicitou.",
      write_conflict:"A sala recebeu outra alteração. Atualize antes de enviar novo comando.",
      write_conflict_or_revoked:"A autorização, a evidência ou a versão mudou durante o envio.",
      invalid_state:"A ação não se aplica ao estado atual da sala.",
      invalid_task:"Confira o responsável, o prazo e a situação da tarefa.",
    };
    throw new HttpError(messages[cause.code]?409:400,messages[cause.code]??"Revise os campos do comando.",cause.code);
  }
  throw cause;
}

async function contextual(env:Env,auth:Session,room:string,city:string) {
  const user=auth.user, at=Date.now();
  const [access]=await activeGrants(env,user,at,city);
  if(!access) throw new HttpError(404,"Sala indisponível.");
  const before=new Date(access.historyFrom).toISOString();
  const linked=`FROM mention_incident_links l JOIN mentions m ON m.tenant_id=l.tenant_id AND m.id=l.mention_id
    WHERE l.tenant_id=? AND l.incident_id=? AND m.municipality_code=? AND m.status<>'dismissed'
    AND julianday(m.captured_at)>=julianday(?)`;
  const [signals,alerts,voice,nexus,forecast]=await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS total "+linked).bind(user.tenantId,room,city,before).first<{total:number}>(),
    env.SENTINEL_ENABLED==="true"?env.DB.prepare(`SELECT COUNT(DISTINCT a.id) AS total FROM sentinel_alerts a
      JOIN cases c ON c.tenant_id=a.tenant_id AND c.id=a.case_id AND c.merged_into IS NULL AND c.municipality_code=?
      WHERE a.tenant_id=? AND a.closed_at IS NULL AND julianday(a.opened_at)>=julianday(?) AND EXISTS(
        SELECT 1 FROM case_mentions cm JOIN mention_incident_links l ON l.mention_id=cm.mention_id AND l.tenant_id=c.tenant_id
        WHERE cm.case_id=c.id AND l.incident_id=?)`).bind(city,user.tenantId,before,room).first<{total:number}>():null,
    voiceAvailable(env)?env.DB.prepare(`SELECT COUNT(*) AS total FROM (
      SELECT DISTINCT t.recording_id,t.start_sample FROM voice_transcripts t
      JOIN voice_recordings r ON r.tenant_id=t.tenant_id AND r.id=t.recording_id
      JOIN voice_sources s ON s.tenant_id=r.tenant_id AND s.id=r.source_id
      WHERE t.tenant_id=? AND s.municipality=? AND ? IN(s.owner_id,s.reviewer_id)
        AND t.origin='reviewer' AND r.state='ready' AND r.expires_ms>? AND s.revoked_ms IS NULL AND s.expires_ms>?
        AND t.created_ms>=?)`).bind(user.tenantId,city,user.id,at,at,Math.max(access.historyFrom,at-7*86400000)).first<{total:number}>():null,
    territorialRelations(env,user,{code:city,historyFrom:access.historyFrom},atlasWindow(7,at)),
    forecastAvailable(env)?forecastOptions(env,auth).then(async rows=>{
      const selected=rows.find(o=>o.code===city&&o.metric==="signals");
      if(!selected) return null;
      const data=await outlook(env,auth,city,"signals",at);
      return data.synthetic||!data.projection?null:{origin:data.origin,above:data.projection.anomaly.above};
    }).catch(()=>null):null,
  ]);
  return {linkedSignals:signals?.total??0,activeAlerts:alerts?.total??null,reviewedClips:voice?.total??null,
    nexus,forecast,copilot:copilotFlags(env).available};
}

export async function responseRoute(request:Request,env:Env,user:AuthUser,path:string){
  if(!path.startsWith("/api/response/")) return null;
  if(!available(env)) throw new HttpError(404,"Response indisponível.");
  const auth=await requireSession(request,env);
  if(auth.user.id!==user.id||auth.user.tenantId!==user.tenantId) throw new HttpError(409,"A sessão mudou.");
  const send=(data:unknown,status=200)=>json(data,status,corsHeaders(request,env));
  const post=request.method==="POST", get=request.method==="GET";
  if(!get&&!post) throw new HttpError(405,"Método indisponível.");
  await enforceRequestRate(request,env,post?"response_write":"response_read",post?35:80,[user.tenantId,user.id]);
  const query=new URL(request.url).searchParams;
  const repo=new D1Response(env,auth);
  if(path==="/api/response/rooms"&&get&&query.size===0)
    return send({rooms:await repo.list(),preview:preview(env),writable:writable(env)});
  const route=path.match(/^\/api\/response\/rooms\/([^/]+)(?:\/(command|context))?$/u);
  if(!route||!validId(route[1])) throw new HttpError(404,"Sala indisponível.");
  const [,room,action]=route;
  try {
    if(post&&action==="command"&&query.size===0){
      if(!writable(env)) throw new HttpError(409,"A escrita está desabilitada nesta instalação.");
      const body=await readJson<{expectedSeq?:number;nonce?:string;command?:unknown}>(request);
      if(typeof body.nonce!=="string"||!nonce.test(body.nonce)||!Number.isSafeInteger(body.expectedSeq)||body.expectedSeq!<0)
        throw new HttpError(400,"Informe a revisão e a chave da solicitação.");
      const command=parse(body.command), expected=body.expectedSeq!;
      const digest=await sha256Text(JSON.stringify([room,expected,command]));
      const commands=new D1Response(env,auth,{nonce:body.nonce,digest});
      const previous=await commands.receipt(room);
      if(previous) return send(previous);
      try{
        return send(await execute(commands,commands.actor,room,expected,command,true,()=>new Date().toISOString()),201);
      }catch(err){
        const recorded=await commands.receipt(room);
        if(recorded) return send(recorded);
        throw err;
      }
    }
    if(!get) throw new HttpError(405,"Método indisponível.");
    if(action==="context"&&query.size===0) {
      if(!await repo.principal(repo.actor,room)) throw new HttpError(404,"Sala indisponível.");
      const place=(await repo.metadata(room)).place;
      if(!place) throw new HttpError(404,"Sala indisponível.");
      const evidence=await contextual(env,auth,room,place.city);
      if(!await repo.principal(repo.actor,room)) throw new HttpError(404,"Sala indisponível.");
      return send(evidence);
    }
    if(action||query.size>1||(query.size>0&&!query.has("before"))) throw new HttpError(400,"Consulta inválida.");
    const first=query.get("before"), before=first===null?2001:Number(first);
    if(!Number.isSafeInteger(before)||before<1||before>2001) throw new HttpError(400,"Página inválida.");
    const data=await readRoom(repo,repo.actor,room,true), metadata=await repo.metadata(room);
    if(!metadata.place) throw new HttpError(404,"Sala indisponível.");
    const page=data.timeline.filter(event=>event.seq<before).slice(-60).reverse();
    const capabilities=await repo.principal(repo.actor,room);
    if(!capabilities) throw new HttpError(404,"Sala indisponível.");
    const asOf=new Date(Math.max(Date.now(),Date.parse(data.room.lastAt))).toISOString();
    return send({...metadata,room:data.room,timeline:page,nextBefore:page.length&&page.at(-1)!.seq>1?page.at(-1)!.seq:null,
      capabilities,sla:sla(data.room,asOf),asOf,writable:writable(env)});
  }catch(cause){translate(cause);}
}
