export type Actor={tenantId:string;actorId:string};
export type Ref={id:string;version:string};
export type Institution={tenantId:string;id:string;name:string;kind:"executive"|"legislative"|"regulatory"|"justice"|"civil"|"other";municipality:string|null;competence:string;ref:Ref};
export type Act={tenantId:string;id:string;institutionId:string;version:number;title:string;kind:"proposal"|"norm"|"notice"|"decision";stage:"introduced"|"in_progress"|"published"|"withdrawn"|"revoked"|"unknown";publishedAt:number|null;availableAt:number;ref:Ref};
export type Meeting={tenantId:string;id:string;institutionId:string;title:string;start:number;end:number;status:"scheduled"|"held"|"cancelled";ref:Ref};
export type Commitment={tenantId:string;id:string;institutionId:string;meetingId:string|null;description:string;ownerId:string;dueAt:number|null;origin:Ref};
export type Change={kind:"create";record:Commitment}|{kind:"complete"|"cancel"|"reopen";reason:string;ref:Ref};
export type Event={tenantId:string;id:string;seq:number;actorId:string;at:number;change:Change};
export type State={record:Commitment;seq:number;status:"open"|"completed"|"cancelled";lastAt:number};
export function requireOk(v:unknown,code:string):asserts v {if(!v)throw Error(code)}
export const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(v);
export const time=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=8640000000000000;
const text=(v:unknown,max:number):v is string=>typeof v==="string"&&v.trim().length>0&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v)&&new TextEncoder().encode(v).length<=max;
export const ref=(v:unknown):v is Ref=>!!v&&typeof v==="object"&&id((v as Ref).id)&&id((v as Ref).version);
const enumIn=(v:unknown,values:string[])=>typeof v==="string"&&values.includes(v);
export function validateInstitution(x:Institution,tenant:string){
 requireOk(x&&id(tenant)&&x.tenantId===tenant&&id(x.id)&&text(x.name,300)&&enumIn(x.kind,["executive","legislative","regulatory","justice","civil","other"])&&(x.municipality===null||typeof x.municipality==="string"&&/^22\d{5}$/.test(x.municipality))&&text(x.competence,4000)&&ref(x.ref),"invalid_institution");
}
export function validateAct(x:Act,tenant:string){
 requireOk(x&&x.tenantId===tenant&&id(x.id)&&id(x.institutionId)&&Number.isSafeInteger(x.version)&&x.version>0&&text(x.title,500)&&enumIn(x.kind,["proposal","norm","notice","decision"])&&enumIn(x.stage,["introduced","in_progress","published","withdrawn","revoked","unknown"])&&time(x.availableAt)&&(x.publishedAt===null||time(x.publishedAt)&&x.publishedAt<=x.availableAt)&&ref(x.ref),"invalid_act");
 requireOk(x.stage!=="published"||x.publishedAt!==null,"missing_publication");
 requireOk(x.kind==="proposal"||!["introduced","in_progress","withdrawn"].includes(x.stage),"invalid_stage");
 // Published proposal is still a proposal, never a law. No effective-date inference.
}
export function latestActs(rows:readonly Act[],tenant:string,asOf:number):Act[]{
 requireOk(id(tenant)&&time(asOf)&&rows.length<=2000,"invalid_query");
 const versions=new Set<string>(),latest=new Map<string,Act>(),identity=new Map<string,Act>();
 for(const a of rows){
  validateAct(a,tenant); const key=JSON.stringify([a.id,a.version]); requireOk(!versions.has(key),"duplicate_version"); versions.add(key);
  const original=identity.get(a.id);
  if(original)requireOk(original.institutionId===a.institutionId&&original.kind===a.kind,"changed_identity");
  identity.set(a.id,a);
  if(a.availableAt>asOf)continue;
  const prev=latest.get(a.id);
  if(!prev||a.version>prev.version)latest.set(a.id,a);
 }
 return [...latest.values()].sort((a,b)=>b.availableAt-a.availableAt||a.id.localeCompare(b.id));
}
export function agenda(rows:readonly Meeting[],tenant:string,start:number,end:number):Meeting[]{
 requireOk(id(tenant)&&time(start)&&time(end)&&end>start&&rows.length<=2000,"invalid_query");
 const seen=new Set<string>();
 for(const m of rows){
  requireOk(m&&m.tenantId===tenant&&id(m.id)&&id(m.institutionId)&&text(m.title,500)&&time(m.start)&&time(m.end)&&m.end>m.start&&enumIn(m.status,["scheduled","held","cancelled"])&&ref(m.ref)&&!seen.has(m.id),"invalid_meeting");seen.add(m.id);
 }
 return rows.filter(m=>m.start<end&&m.end>start).sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id));
}
export function validateCommitment(c:Commitment,tenant:string,recordId:string){
 requireOk(c&&c.tenantId===tenant&&c.id===recordId&&id(c.id)&&id(c.institutionId)&&(c.meetingId===null||id(c.meetingId))&&text(c.description,4000)&&id(c.ownerId)&&(c.dueAt===null||time(c.dueAt))&&ref(c.origin),"invalid_commitment");
}
export function parse(raw:unknown):Change{
 requireOk(raw&&typeof raw==="object","invalid_change");
 const x=raw as Change;
 if(x.kind==="create"){
  requireOk(x.record&&typeof x.record==="object","invalid_record");
  const c=x.record;
  return {kind:"create",record:{tenantId:c.tenantId,id:c.id,institutionId:c.institutionId,meetingId:c.meetingId,description:c.description,ownerId:c.ownerId,dueAt:c.dueAt,origin:{id:c.origin?.id,version:c.origin?.version}}};
 }
 requireOk(enumIn(x.kind,["complete","cancel","reopen"])&&text((x as Exclude<Change,{kind:"create"}>).reason,2000)&&ref((x as Exclude<Change,{kind:"create"}>).ref),"invalid_change");
 const c=x as Exclude<Change,{kind:"create"}>;
 return {kind:c.kind,reason:c.reason,ref:{id:c.ref.id,version:c.ref.version}};
}
export function apply(s:State|null,e:Event):State{
 requireOk(e&&id(e.tenantId)&&id(e.id)&&id(e.actorId)&&time(e.at)&&Number.isSafeInteger(e.seq)&&e.seq===(s?.seq??0)+1&&e.seq<=1000,"invalid_event");
 const c=parse(e.change);
 if(c.kind==="create"){
  requireOk(!s,"already_created");validateCommitment(c.record,e.tenantId,e.id);
  return {record:c.record,seq:e.seq,status:"open",lastAt:e.at};
 }
 requireOk(s&&s.record.tenantId===e.tenantId&&s.record.id===e.id&&e.at>=s.lastAt,"invalid_history");
 requireOk(c.kind==="reopen"?s.status!=="open":s.status==="open","invalid_transition");
 return {...s,seq:e.seq,lastAt:e.at,status:c.kind==="complete"?"completed":c.kind==="cancel"?"cancelled":"open"};
}
export function replay(events:readonly Event[]):State|null{
 requireOk(events.length<=1000,"history_limit");let s:State|null=null;for(const e of events)s=apply(s,e);return s;
}
export function dueStatus(s:State,now:number):"overdue"|"pending"|"no_deadline"|"closed"{
 requireOk(time(now),"invalid_time");if(s.status!=="open")return "closed";return s.record.dueAt===null?"no_deadline":s.record.dueAt<now?"overdue":"pending";
}
