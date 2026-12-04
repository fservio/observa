import {agenda, id, ref, requireOk, time, validateAct, validateInstitution, type Act, type Ref} from "./engine";

type Base={title:string;ref:Ref;validUntil:number|null;archived:boolean};
export type Entry=
  | Base&{kind:"institution";institutionId:null;category:"executive"|"legislative"|"regulatory"|"justice"|"civil"|"other";competence:string}
  | Base&{kind:"act";institutionId:string;actKind:Act["kind"];stage:Act["stage"];number:string;publishedAt:number|null;
      legalFrom:number|null;legalUntil:number|null;relatedId:string|null;effect:"amends"|"revokes"|"origin"|null}
  | Base&{kind:"meeting";institutionId:string;start:number;end:number;status:"scheduled"|"held"|"cancelled";incidentId:string|null}
  | Base&{kind:"relation";institutionId:string;relatedId:string;responsibility:string};
type RequestContext={tenantId:string;id:string;city:string;revision:number;now:number};
export const noncePattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
export const cityPattern=/^22\d{5}$/u;

function oneOf<T extends string>(raw:unknown,values:readonly T[]):T {
  requireOk(typeof raw==="string"&&values.some(value=>raw===value),"invalid_field");
  return raw as T;
}
function identifier(raw:unknown):string {
  requireOk(id(raw),"invalid_id");
  return raw;
}
function timestamp(raw:unknown):number {
  requireOk(time(raw),"invalid_time");
  return raw;
}
function optional<T>(value:unknown,parse:(value:unknown)=>T):T|null {
  return value==null?null:parse(value);
}
function text(raw:unknown,max:number):string {
  requireOk(typeof raw==="string"&&raw.trim()&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(raw)
    &&new TextEncoder().encode(raw.trim()).length<=max,"invalid_text");
  return raw.trim();
}
function reference(raw:unknown):Ref {
  requireOk(ref(raw),"invalid_reference");
  return {id:raw.id,version:raw.version};
}
export function parseEntry(raw:unknown,ctx:RequestContext):Entry {
  requireOk(raw&&typeof raw==="object"&&!Array.isArray(raw),"invalid_entry");
  const r=raw as Record<string,unknown>;
  const kind=oneOf(r.kind,["institution","act","meeting","relation"]);
  const base={title:text(r.title,kind==="institution"?300:500),ref:reference(r.ref),
    validUntil:optional(r.validUntil,timestamp),archived:r.archived===true};
  requireOk(base.validUntil===null||base.validUntil>ctx.now,"invalid_validity");
  if(kind==="institution"){
    const category=oneOf(r.category,["executive","legislative","regulatory","justice","civil","other"]);
    const competence=text(r.competence,4000);
    validateInstitution({tenantId:ctx.tenantId,id:ctx.id,name:base.title,kind:category,municipality:ctx.city,competence,ref:base.ref},ctx.tenantId);
    return {...base,kind,category,competence,institutionId:null};
  }
  const institutionId=identifier(r.institutionId);
  requireOk(institutionId!==ctx.id,"self_relation");
  if(kind==="meeting"){
    const start=timestamp(r.start),end=timestamp(r.end),status=oneOf(r.status,["scheduled","held","cancelled"]);
    agenda([{tenantId:ctx.tenantId,id:ctx.id,institutionId,title:base.title,start,end,status,ref:base.ref}],ctx.tenantId,start,end);
    requireOk(status!=="held"||end<=ctx.now,"future_meeting");
    return {...base,kind,institutionId,start,end,status,incidentId:optional(r.incidentId,identifier)};
  }
  if(kind==="relation"){
    const relatedId=identifier(r.relatedId);
    requireOk(relatedId!==ctx.id&&relatedId!==institutionId,"self_relation");
    return {...base,kind,institutionId,relatedId,responsibility:text(r.responsibility,4000)};
  }
  const actKind=oneOf(r.actKind,["proposal","norm","notice","decision"]), stage=oneOf(r.stage,["introduced","in_progress","published","withdrawn","revoked","unknown"]);
  const publishedAt=optional(r.publishedAt,timestamp),legalFrom=optional(r.legalFrom,timestamp),legalUntil=optional(r.legalUntil,timestamp);
  const relatedId=optional(r.relatedId,identifier);
  const effect=optional(r.effect,value=>oneOf(value,["amends","revokes","origin"] as const));
  requireOk((effect===null)===(relatedId===null)&&relatedId!==ctx.id,"invalid_act_relation");
  requireOk(effect===null||actKind==="norm"||actKind==="decision","invalid_act_relation");
  requireOk(legalFrom===null||(["norm","decision"].includes(actKind)&&publishedAt!==null&&["published","revoked"].includes(stage)),"invalid_legal_date");
  requireOk(legalUntil===null||legalFrom!==null&&legalUntil>legalFrom,"invalid_legal_date");
  validateAct({tenantId:ctx.tenantId,id:ctx.id,institutionId,version:ctx.revision,title:base.title,kind:actKind,stage,
    publishedAt,availableAt:ctx.now,ref:base.ref},ctx.tenantId);
  return {...base,kind,institutionId,actKind,stage,number:text(r.number,96),publishedAt,legalFrom,legalUntil,relatedId,effect};
}
