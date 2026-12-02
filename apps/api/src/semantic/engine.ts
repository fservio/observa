// Server-only primitives. ACL and egress flags must originate from authoritative storage.
export type Context = {tenantId:string; actorId:string};
export type Scope = "local" | "ai";
export type Space = {model:string; revision:string; dimensions:number};
export type Candidate = {
  id:string; tenantId:string; actorId:string; version:string; text:string;
  state:"approved"|"draft"|"revoked"; validFrom:number; validUntil:number|null;
  egress:boolean; kind:"institutional_reference"|"public_report"|"approved_fact";
  vector?:{space:Space; values:readonly number[]};
};
const encoder=new TextEncoder();
export const bytes=(s:string)=>encoder.encode(s).length;
export const ident=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(s);
export function assertContext(c:Context){if(!c||!ident(c.tenantId)||!ident(c.actorId))throw Error("invalid_context");}
export function assertSpace(s:Space){if(!s||!ident(s.model)||!ident(s.revision)||!Number.isInteger(s.dimensions)||s.dimensions<2||s.dimensions>3072)throw Error("invalid_space");}
export function sameSpace(a:Space,b:Space){assertSpace(a);assertSpace(b);return a.model===b.model&&a.revision===b.revision&&a.dimensions===b.dimensions;}
export function checkVector(v:readonly number[],s:Space):number{
  assertSpace(s);
  if(!Array.isArray(v)||v.length!==s.dimensions||!v.every(x=>typeof x==="number"&&Number.isFinite(x)&&Math.abs(x)<=1e6))throw Error("invalid_vector");
  let sum=0;for(const x of v)sum+=x*x;
  const norm=Math.sqrt(sum);if(!Number.isFinite(norm)||norm<1e-12)throw Error("zero_vector");
  return norm;
}
export function cosine(a:readonly number[],b:readonly number[],s:Space):number{
  const na=checkVector(a,s),nb=checkVector(b,s);
  let dot=0;for(let i=0;i<a.length;i++)dot+=(a[i]/na)*(b[i]/nb);
  return Math.max(-1,Math.min(1,dot));
}
export function assertQuery(q:string){
  if(typeof q!=="string"||!q.trim()||bytes(q)>2000)throw Error("invalid_query");
}
const stop=new Set("para com dos das uma que por como qual quais sobre nos nas aos pelo pela".split(" "));
export function terms(t:string):Set<string>{
  return new Set(t.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(x=>x.length>=3&&!stop.has(x)));
}
export function lexical(q:Set<string>,t:Set<string>):number{
  if(!q.size)return 0;let n=0;for(const w of q)if(t.has(w))n++;return n/q.size;
}
export function assertCandidate(ctx:Context,c:Candidate,scope:Scope,now:number){
  assertContext(ctx);
  if(scope!=="ai"&&scope!=="local")throw Error("invalid_scope");
  if(!Number.isSafeInteger(now)||now<0)throw Error("invalid_clock");
  if(!c||c.tenantId!==ctx.tenantId||c.actorId!==ctx.actorId)throw Error("access_mismatch");
  if(!ident(c.id)||!ident(c.version)||typeof c.text!=="string"||!c.text.trim()||bytes(c.text)>3000||
    c.state!=="approved"||!Number.isSafeInteger(c.validFrom)||c.validFrom<0||c.validFrom>now||
    (c.validUntil!==null&&(!Number.isSafeInteger(c.validUntil)||c.validUntil<=now||c.validUntil<=c.validFrom))||
    typeof c.egress!=="boolean"||!["institutional_reference","public_report","approved_fact"].includes(c.kind))throw Error("invalid_candidate");
  // OBS-011 preserves this evidence kind over the AI Core contract.
  if(scope==="ai"&&!c.egress)throw Error("egress_denied");
}
export type Ranked = {candidate:Candidate; lexical:number; semantic:number|null; score:number; lexicalRank:number|null; semanticRank:number|null};
export function hybrid(ctx:Context,query:string,queryVector:readonly number[]|null,space:Space,candidates:readonly Candidate[],scope:Scope,now:number,opts:{limit?:number;minCosine?:number;complete:boolean}){
  assertContext(ctx);assertQuery(query);assertSpace(space);
  const limit=opts.limit??8, min=opts.minCosine??0.55;
  if(!Number.isInteger(limit)||limit<1||limit>20||!Number.isFinite(min)||min<0||min>1||typeof opts.complete!=="boolean")throw Error("invalid_limits");
  if(!Array.isArray(candidates)||candidates.length>200)throw Error("candidate_limit");
  if(queryVector!==null)checkVector(queryVector,space);
  const seen=new Set<string>(),q=terms(query);
  let compatible=0;
  const rows:Ranked[]=candidates.map(c=>{
    assertCandidate(ctx,c,scope,now);
    if(seen.has(c.id))throw Error("duplicate_id");seen.add(c.id);
    let semantic:number|null=null;
    if(queryVector!==null&&c.vector&&sameSpace(c.vector.space,space)){semantic=cosine(queryVector,c.vector.values,space);compatible++;}
    return {candidate:c,lexical:lexical(q,terms(c.text)),semantic,score:0,lexicalRank:null,semanticRank:null};
  });
  const tie=(a:Ranked,b:Ranked)=>a.candidate.id.localeCompare(b.candidate.id);
  const l=rows.filter(r=>r.lexical>0).sort((a,b)=>b.lexical-a.lexical||tie(a,b));
  const v=rows.filter(r=>r.semantic!==null&&r.semantic>=min).sort((a,b)=>b.semantic!-a.semantic!||tie(a,b));
  l.forEach((r,i)=>{r.lexicalRank=i+1;r.score+=1/(60+i+1);});
  v.forEach((r,i)=>{r.semanticRank=i+1;r.score+=1/(60+i+1);});
  const sorted=rows.filter(r=>r.score>0).sort((a,b)=>b.score-a.score||tie(a,b));
  let used=0;
  const results:Ranked[]=[];
  for(const r of sorted){const n=bytes(r.candidate.text);if(results.length<limit&&used+n<=24000){results.push(r);used+=n;}}
  return {results,candidateCount:rows.length,compatibleVectors:compatible,complete:opts.complete,
    vectorCoverage:queryVector===null||!rows.length?null:compatible/rows.length,mode:queryVector===null?"lexical":"hybrid",
    omittedMatches:sorted.length-results.length};
}
// Hash binds cache entries to tenant, version, model space, and exact text. No cross-tenant sharing.
export async function cacheKey(tenantId:string,id:string,version:string,text:string,space:Space){
  if(!ident(tenantId)||!ident(id)||!ident(version)||typeof text!=="string"||!text.trim()||bytes(text)>3000)throw Error("invalid_cache_input");
  assertSpace(space);
  const digest=await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify([tenantId,id,version,space.model,space.revision,space.dimensions,text])));
  return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
export function toCore(ctx:Context,rows:readonly Ranked[],now:number){
  if(rows.length>8)throw Error("core_limit");
  return rows.map(({candidate:c})=>{
    assertCandidate(ctx,c,"ai",now);
    return {id:c.id,tenantId:c.tenantId,version:c.version,kind:c.kind,text:c.text};
  });
}
