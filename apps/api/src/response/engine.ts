// OBS-018: deterministic human-operated crisis coordination. No autonomous actions.
export type Ref={id:string;version:string};
export type Command =
 | {kind:"create";incidentId:string;title:string}
 | {kind:"activate"}
 | {kind:"task";taskId:string;assigneeId:string;description:string;dueAt:string}
 | {kind:"complete";taskId:string;note:string}
 | {kind:"reassign";taskId:string;assigneeId:string;note:string}
 | {kind:"cancel_task";taskId:string;note:string}
 | {kind:"decision";note:string;refs:Ref[]}
 | {kind:"request_close";note:string;refs:Ref[]}
 | {kind:"close"}
 | {kind:"reopen";note:string}
 | {kind:"review";note:string};
export type Event={tenantId:string;roomId:string;seq:number;actorId:string;at:string;command:Command};
export type Principal={tenantId:string;actorId:string;coordinate:boolean;contribute:boolean;approve:boolean};
export type Task={id:string;assigneeId:string;description:string;dueAt:string;completedAt:string|null;cancelledAt:string|null};
export type Room={tenantId:string;roomId:string;incidentId:string;title:string;seq:number;status:"draft"|"active"|"closing"|"closed";tasks:Task[];closure:{actorId:string;refs:Ref[]}|null;reviewed:boolean;lastAt:string};
export class ResponseError extends Error {constructor(public code:string){super(code)}}
export function demand(v:unknown,code:string):asserts v {if(!v)throw new ResponseError(code)}
export const validId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v);
export const validTime=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const text=(v:unknown,max:number):v is string=>typeof v==="string"&&!!v.trim()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(v)&&new TextEncoder().encode(v).length<=max;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
function keys(o:Record<string,unknown>,ks:string[]){demand(Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k)),"invalid_fields")}
function refs(v:unknown):Ref[]{
 demand(Array.isArray(v)&&v.length>=1&&v.length<=20,"invalid_refs");
 const seen=new Set<string>();return v.map(r=>{
 demand(object(r),"invalid_ref");keys(r,["id","version"]);
 demand(validId(r.id)&&validId(r.version)&&!seen.has(r.id),"invalid_ref");
 seen.add(r.id);return {id:r.id,version:r.version};
 });
}
export function parse(v:unknown):Command{
 demand(object(v),"invalid_command");
 switch(v.kind){
 case "create":keys(v,["kind","incidentId","title"]);demand(validId(v.incidentId)&&text(v.title,240),"invalid_create");return {kind:v.kind,incidentId:v.incidentId,title:v.title};
 case "activate":case "close":keys(v,["kind"]);return {kind:v.kind};
 case "task":keys(v,["kind","taskId","assigneeId","description","dueAt"]);demand(validId(v.taskId)&&validId(v.assigneeId)&&text(v.description,2000)&&validTime(v.dueAt),"invalid_task");return {kind:v.kind,taskId:v.taskId,assigneeId:v.assigneeId,description:v.description,dueAt:v.dueAt};
 case "reassign":keys(v,["kind","taskId","assigneeId","note"]);demand(validId(v.taskId)&&validId(v.assigneeId)&&text(v.note,4000),"invalid_reassign");return {kind:v.kind,taskId:v.taskId,assigneeId:v.assigneeId,note:v.note};
 case "complete":case "cancel_task":keys(v,["kind","taskId","note"]);demand(validId(v.taskId)&&text(v.note,4000),"invalid_completion");return {kind:v.kind,taskId:v.taskId,note:v.note};
 case "decision":case "request_close":keys(v,["kind","note","refs"]);demand(text(v.note,4000),"invalid_note");return {kind:v.kind,note:v.note,refs:refs(v.refs)};
 case "reopen":case "review":keys(v,["kind","note"]);demand(text(v.note,4000),"invalid_note");return {kind:v.kind,note:v.note};
 default:throw new ResponseError("invalid_kind");
 }
}
export function apply(s:Room|null,e:Event):Room{
 demand(validId(e.tenantId)&&validId(e.roomId)&&validId(e.actorId)&&validTime(e.at)&&Number.isSafeInteger(e.seq)&&e.seq>0&&e.seq<=2000,"invalid_event");
 const c=parse(e.command);
 if(!s){demand(e.seq===1&&c.kind==="create","missing_creation");return {tenantId:e.tenantId,roomId:e.roomId,incidentId:c.incidentId,title:c.title,seq:1,status:"draft",tasks:[],closure:null,reviewed:false,lastAt:e.at}}
 demand(s.tenantId===e.tenantId&&s.roomId===e.roomId&&e.seq===s.seq+1&&e.at>=s.lastAt,"event_conflict");
 const next:Room={...s,seq:e.seq,lastAt:e.at,tasks:s.tasks.map(t=>({...t}))};
 switch(c.kind){
 case "create":throw new ResponseError("already_created");
 case "activate":demand(s.status==="draft","invalid_state");next.status="active";break;
 case "task":demand(s.status==="active","invalid_state");demand(s.tasks.length<250&&!s.tasks.some(t=>t.id===c.taskId)&&c.dueAt>e.at,"invalid_task");next.tasks.push({id:c.taskId,assigneeId:c.assigneeId,description:c.description,dueAt:c.dueAt,completedAt:null,cancelledAt:null});break;
 case "complete":{demand(s.status==="active","invalid_state");const t=next.tasks.find(t=>t.id===c.taskId);demand(t&&!t.completedAt&&!t.cancelledAt,"invalid_task");t.completedAt=e.at;break}
 case "reassign":case "cancel_task":{demand(s.status==="active","invalid_state");const t=next.tasks.find(t=>t.id===c.taskId);demand(t&&!t.completedAt&&!t.cancelledAt,"invalid_task");if(c.kind==="reassign"){demand(t.assigneeId!==c.assigneeId,"invalid_task");t.assigneeId=c.assigneeId}else t.cancelledAt=e.at;break}
 case "decision":demand(s.status==="active","invalid_state");break;
 case "request_close":demand(s.status==="active"&&s.tasks.every(t=>t.completedAt!==null||t.cancelledAt!==null),"open_tasks_or_state");next.status="closing";next.closure={actorId:e.actorId,refs:c.refs};break;
 case "close":demand(s.status==="closing"&&s.closure&&s.closure.actorId!==e.actorId,"independent_approval_required");next.status="closed";break;
 case "reopen":demand(s.status==="closed"||s.status==="closing","invalid_state");next.status="active";next.closure=null;next.reviewed=false;break;
 case "review":demand(s.status==="closed"&&!s.reviewed,"invalid_state");next.reviewed=true;break;
 }
 return next;
}
export function replay(events:readonly Event[]):Room|null{
 demand(events.length<=2000,"history_limit");
 return events.reduce<Room|null>((s,e)=>apply(s,e),null);
}
export function authorize(p:Principal,s:Room|null,c:Command){
 demand(validId(p.tenantId)&&validId(p.actorId)&&(!s||s.tenantId===p.tenantId),"forbidden");
 if(c.kind==="close")demand(p.approve===true,"forbidden");
 else if(c.kind==="complete"){const t=s?.tasks.find(t=>t.id===c.taskId);demand(p.coordinate===true||(p.contribute===true&&t?.assigneeId===p.actorId),"forbidden")}
 else if(c.kind==="decision")demand(p.coordinate===true||p.contribute===true,"forbidden");
 else demand(p.coordinate===true,"forbidden");
}
export function sla(s:Room,asOf:string){
 demand(validTime(asOf)&&asOf>=s.lastAt,"invalid_clock");
 return s.tasks.map(t=>({taskId:t.id,dueAt:t.dueAt,status:t.cancelledAt?"cancelled":t.completedAt?(t.completedAt>t.dueAt?"completed_late":"completed_on_time"):(asOf>t.dueAt?"overdue":"pending")}));
}
