import {apply,authorize,demand,parse,replay,validId,validTime,type Event,type Principal,type Ref,type Room} from "./engine";
export type Actor={tenantId:string;actorId:string};
export type Guard={incidentId:string;assigneeId?:string;refs:Ref[];verifiedResolution:boolean};
export interface Repository {
 // Return null for unauthorized/missing session or object. For creation, authorize against incident.
 principal(actor:Actor,roomId:string,incidentId?:string):Promise<Principal|null>;
 history(actor:Actor,roomId:string):Promise<readonly Event[]>;
 // Must use current authoritative object ACL, incident/assignee scope and evidence versions.
 check(actor:Actor,roomId:string,guard:Guard):Promise<boolean>;
 // MUST atomically check current session/ACL, guard and expected seq with append.
 // No unsafe fallback; adapter must remain disabled until this guarantee is implemented.
 appendAtomic(actor:Actor,event:Event,expected:number,guard:Guard,status:Room["status"]):Promise<boolean>;
}
export async function execute(repo:Repository,actor:Actor,roomId:string,expected:number,raw:unknown,enabled:boolean,now:()=>string):Promise<{seq:number;status:Room["status"]}>{
 demand(enabled===true,"disabled");demand(validId(actor.tenantId)&&validId(actor.actorId)&&validId(roomId)&&Number.isSafeInteger(expected)&&expected>=0&&expected<2000,"invalid_request");
 const c=parse(raw);
 const refresh=async()=>{
  const p=await repo.principal(actor,roomId,c.kind==="create"?c.incidentId:undefined);
  demand(p&&p.actorId===actor.actorId&&p.tenantId===actor.tenantId,"forbidden");return p;
 };
 let principal=await refresh();
 const events=await repo.history(actor,roomId);
 demand(events.every(e=>e.tenantId===actor.tenantId&&e.roomId===roomId),"invalid_history");
 const s=replay(events);demand((s?.seq??0)===expected,"write_conflict");
 demand(c.kind==="create"?!s:!!s,"invalid_state");
 authorize(principal,s,c);
 const guard:Guard={incidentId:c.kind==="create"?c.incidentId:s!.incidentId,
 refs:c.kind==="decision"||c.kind==="request_close"?c.refs:c.kind==="close"?s!.closure?.refs??[]:[],
 verifiedResolution:c.kind==="request_close"||c.kind==="close",
 ...((c.kind==="task"||c.kind==="reassign")?{assigneeId:c.assigneeId}:{})};
 demand(await repo.check(actor,roomId,guard),"guard_failed");
 principal=await refresh();authorize(principal,s,c);
 const at=now();demand(validTime(at),"invalid_clock");
 const event:Event={tenantId:actor.tenantId,roomId,actorId:actor.actorId,seq:expected+1,at,command:c};
 const next=apply(s,event);
 demand(await repo.appendAtomic(actor,event,expected,guard,next.status),"write_conflict_or_revoked");
 // Return no source texts; read endpoint separately revalidates ACL.
 return {seq:next.seq,status:next.status};
}

export async function readRoom(repo:Repository,actor:Actor,roomId:string,enabled:boolean):Promise<{room:Room;timeline:readonly Event[]}>{
 demand(enabled===true,"disabled");demand(validId(actor.tenantId)&&validId(actor.actorId)&&validId(roomId),"invalid_request");
 const check=async()=>{const p=await repo.principal(actor,roomId);demand(p&&p.tenantId===actor.tenantId&&p.actorId===actor.actorId,"forbidden")};
 // Contract: room ACL must cover all historical notes and refs; no raw source texts stored.
 await check();
 const events=await repo.history(actor,roomId);
 demand(events.every(e=>e.tenantId===actor.tenantId&&e.roomId===roomId),"invalid_history");
 const room=replay(events);demand(room,"not_found");
 await check();
 return {room,timeline:events};
}
