import {apply,replay,parse,requireOk,id,time,validateCommitment,type Actor,type Event,type Ref,type State} from "./engine";
export type Guard={institutionId:string;meetingId:string|null;ownerId:string;refs:Ref[];operation:"create"|"complete"|"cancel"|"reopen"};
export interface Repository{
 // Current authenticated session, object ACL, role, source version and organization scope.
 history(actor:Actor,recordId:string):Promise<readonly Event[]|null>;
 check(actor:Actor,recordId:string,guard:Guard):Promise<boolean>;
 // Atomically check session, all object/source guards and expected seq, then append.
 // No write route may be enabled until the adapter demonstrates this guarantee.
 appendAtomic(actor:Actor,event:Event,expected:number,guard:Guard):Promise<boolean>;
}
export async function execute(repo:Repository,actor:Actor,recordId:string,expected:number,raw:unknown,enabled:boolean,clock:()=>number):Promise<State>{
 requireOk(enabled===true,"disabled");
 requireOk(id(actor.tenantId)&&id(actor.actorId)&&id(recordId)&&Number.isSafeInteger(expected)&&expected>=0&&expected<1000,"invalid_request");
 const c=parse(raw);
 if(c.kind==="create")validateCommitment(c.record,actor.tenantId,recordId);
 const history=await repo.history(actor,recordId);
 requireOk(history&&history.every(e=>e.tenantId===actor.tenantId&&e.id===recordId),"not_found");
 const state=replay(history);requireOk((state?.seq??0)===expected,"conflict");
 requireOk(c.kind==="create"?!state:!!state,"invalid_state");
 const record=c.kind==="create"?c.record:state!.record;
 const guard:Guard={institutionId:record.institutionId,meetingId:record.meetingId,ownerId:record.ownerId,refs:c.kind==="create"?[record.origin]:[record.origin,c.ref],operation:c.kind};
 requireOk(await repo.check(actor,recordId,guard),"forbidden");
 const now=clock();requireOk(time(now),"invalid_time");
 const event:Event={tenantId:actor.tenantId,id:recordId,seq:expected+1,actorId:actor.actorId,at:now,change:c};
 const next=apply(state,event);
 requireOk(await repo.appendAtomic(actor,event,expected,guard),"conflict_or_revoked");
 return next;
}
