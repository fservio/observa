export type Format = "nota"|"release"|"servico"|"imprensa"|"qa"|"porta_voz"|"interno"|"crise";
export type Principal = {tenantId:string; actorId:string; canEdit:boolean; canReview:boolean};
export type Ref = {id:string; version:string; quote:string};
export type Revision = {tenantId:string; draftId:string; revision:number; authorId:string; body:string; refs:Ref[]; origin:"human"|"ai"};
export type Evidence = {tenantId:string; id:string; version:string; text:string; kind:"public_report"|"approved_fact"|"institutional_reference"|"observed_record"};
export type Decision = "approved"|"rejected";
export class EditorialError extends Error { constructor(public code:string){super(code)} }
const fail=(code:string):never=>{throw new EditorialError(code)};
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v);
const bytes=(v:string)=>new TextEncoder().encode(v).length;
const string=(v:unknown,max:number):v is string=>typeof v==="string"&&!!v.trim()&&bytes(v)<=max;
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(o:Record<string,unknown>,ks:string[])=>Object.keys(o).length===ks.length&&ks.every(k=>Object.prototype.hasOwnProperty.call(o,k));
export const formats:readonly Format[]=Object.freeze(["nota","release","servico","imprensa","qa","porta_voz","interno","crise"]);
export function parseDraft(v:unknown):{format:Format; title:string}{
 if(!obj(v)||!exact(v,["format","title"])||!formats.includes(v.format as Format)||!string(v.title,240))return fail("invalid_draft");
 return {format:v.format as Format,title:v.title.trim()};
}
export function parseRefs(v:unknown):Ref[]{
 if(!Array.isArray(v)||v.length>20)return fail("invalid_refs");
 const out:Ref[]=[]; const keys=new Set<string>();
 for(const r of v){
  if(!obj(r)||!exact(r,["id","version","quote"])||!id(r.id)||!id(r.version)||!string(r.quote,1200)||r.quote.trim().length<8)return fail("invalid_ref");
  const k=JSON.stringify([r.id,r.version,r.quote]); if(keys.has(k))return fail("duplicate_ref"); keys.add(k);
  out.push({id:r.id,version:r.version,quote:r.quote});
 }
 return out;
}
export function parseEdit(v:unknown):{expectedRevision:number; body:string; refs:Ref[]}{
 if(!obj(v)||!exact(v,["expectedRevision","body","refs"])||!Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<0||!string(v.body,12000))return fail("invalid_edit");
 return {expectedRevision:Number(v.expectedRevision),body:v.body,refs:parseRefs(v.refs)};
}
export function authorize(p:Principal, tenant:string, action:"edit"|"review"){
 if(!p||!id(p.tenantId)||!id(p.actorId)||p.tenantId!==tenant)return fail("not_found");
 if(action==="edit"?p.canEdit!==true:p.canReview!==true)return fail("forbidden");
}
// Caller retrieves every evidence by authoritative object ACL and current version; no client-supplied evidence.
export function verifyRefs(tenant:string,refs:readonly Ref[],evidence:readonly Evidence[]){
 if(!id(tenant))return fail("invalid_tenant");
 const map=new Map<string,Evidence>();
 for(const e of evidence){
  if(!e||e.tenantId!==tenant||!id(e.id)||!id(e.version)||!string(e.text,64000)||!["public_report","approved_fact","institutional_reference","observed_record"].includes(e.kind)||map.has(e.id))return fail("invalid_evidence");
  map.set(e.id,e);
 }
 for(const r of parseRefs(refs)){
  const e=map.get(r.id);
  if(!e||e.version!==r.version||!e.text.includes(r.quote))return fail("stale_or_missing_evidence");
 }
}
// Source references are not proof of entailment. This checklist is a human attestation, not a fact checker.
export const reviewKeys=["claimsChecked","operationalFactsChecked","privacyChecked","channelChecked","uncertaintyChecked"] as const;
export function parseReview(v:unknown):{revision:number; decision:Decision; reason:string; checklist:Record<string,boolean>}{
 if(!obj(v)||!exact(v,["revision","decision","reason","checklist"])||!Number.isSafeInteger(v.revision)||Number(v.revision)<1||
    (v.decision!=="approved"&&v.decision!=="rejected")||!string(v.reason,2000)||!obj(v.checklist)||!exact(v.checklist,[...reviewKeys]))return fail("invalid_review");
 const c=v.checklist;
 if(!reviewKeys.every(k=>typeof c[k]==="boolean"))return fail("invalid_checklist");
 if(v.decision==="approved"&&!reviewKeys.every(k=>c[k]===true))return fail("review_incomplete");
 return {revision:Number(v.revision),decision:v.decision,reason:v.reason,checklist:Object.fromEntries(reviewKeys.map(k=>[k,c[k] as boolean]))};
}
export function checkReview(p:Principal,creatorId:string,rev:Revision,raw:unknown,evidence:readonly Evidence[]){
 authorize(p,rev.tenantId,"review");
 const r=parseReview(raw);
 if(p.actorId===creatorId||p.actorId===rev.authorId)return fail("self_approval");
 if(r.revision!==rev.revision)return fail("revision_changed");
 if(r.decision==="approved"){
  if(!rev.refs.length)return fail("no_evidence");
  if(!evidence.some(source=>source.kind==="approved_fact"&&rev.refs.some(ref=>ref.id===source.id)))return fail("no_operational_evidence");
  verifyRefs(rev.tenantId,rev.refs,evidence);
 }
 return r;
}
// Import only a server-returned result of OBS-008/014. AI-generated draft is never approved by import.
// All source versions and citations are revalidated against authoritative evidence by caller.
export function importCoreResult(raw:unknown,tenant:string,evidence:readonly Evidence[]):{body:string;refs:Ref[];origin:"ai"}{
 if(!obj(raw)||raw.requiresHumanReview!==true||!obj(raw.answer)||!string(raw.answer.draft,8000)||!Array.isArray(raw.answer.claims)||!Array.isArray(raw.sources))return fail("invalid_core_result");
 const versions=new Map<string,string>();
 for(const s of raw.sources){
  if(!obj(s)||!id(s.id)||!id(s.version)||versions.has(s.id))return fail("invalid_core_source");
  versions.set(s.id,s.version);
 }
 const refs:Ref[]=[];
 for(const c of raw.answer.claims){
  if(!obj(c)||!Array.isArray(c.refs)||!c.refs.length)return fail("invalid_core_claim");
  for(const r of c.refs){
   if(!obj(r)||!id(r.id)||!string(r.quote,1200)||(!versions.has(r.id)||r.version!==versions.get(r.id)))return fail("invalid_core_ref");
   const ref={id:r.id,version:versions.get(r.id)!,quote:r.quote};
   if(!refs.some(x=>x.id===ref.id&&x.version===ref.version&&x.quote===ref.quote))refs.push(ref);
  }
 }
 if(!refs.length)return fail("no_evidence");
 // Conservative import: every source in the Core context must be represented in the persisted references.
 // An uncited source could still have influenced the free-text draft. Reject rather than lose lineage.
 if([...versions.keys()].some(id=>!refs.some(r=>r.id===id)))return fail("uncited_context_source");
 verifyRefs(tenant,refs,evidence);
 return {body:raw.answer.draft,refs,origin:"ai"};
}
