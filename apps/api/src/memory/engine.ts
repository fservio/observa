// Pure helpers; caller must derive identity, provenance and approval from trusted server state.
export type Context = { tenantId: string; actorId: string };
export type Scope = "local" | "ai";
export type Kind = "institutional_reference" | "public_report" | "approved_fact";
export type Segment = { locator: string; text: string };
export type Chunk = { ordinal: number; locator: string; text: string; searchText: string };
export type Candidate = {
  tenantId:string; actorId:string; documentId:string; versionId:string; chunkId:string;
  title:string; locator:string; text:string; kind:Kind; state:string;
  validFrom:number; validUntil:number|null; egress:number;
};
export type Evidence = {id:string; tenantId:string; version:string; kind:Kind; text:string};
const utf8 = new TextEncoder();
export const byteLength = (s:string) => utf8.encode(s).length;
export const identifier = (s:unknown):s is string => typeof s==="string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(s);
function fail(code:string):never {throw new Error(code);}
export function assertContext(ctx:Context):void {
  if(!ctx||!identifier(ctx.tenantId)||!identifier(ctx.actorId)) fail("invalid_context");
}
export function normalize(s:string):string {
  return s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
}
export function queryTerms(query:string):string[]{
  if(typeof query!=="string"||byteLength(query)>2000) fail("invalid_query");
  const stop=new Set(["para","com","dos","das","uma","que","por","como","qual","quais","sobre","nos","nas","aos","pelo","pela"]);
  return [...new Set(normalize(query).split(" ").filter(t=>t.length>=3&&!stop.has(t)))].slice(0,8);
}
// Exact contiguous excerpts of original extracted text; no normalization of evidence itself.
// Input locators come from the parser (page/section); never infer a page number.
export function chunkSegments(segments:readonly Segment[]):Chunk[]{
  if(!Array.isArray(segments)||segments.length===0||segments.length>2000) fail("invalid_segments");
  const chunks:Chunk[]=[];let total=0;
  for(const segment of segments){
    if(!segment||typeof segment.locator!=="string"||!segment.locator.trim()||byteLength(segment.locator)>200||
      typeof segment.text!=="string"||!segment.text.trim()) fail("invalid_segment");
    total+=byteLength(segment.text);if(total>500_000) fail("document_too_large");
    const chars=Array.from(segment.text as string);
    let start=0;
    while(start<chars.length){
      let end=start, size=0;
      while(end<chars.length){const b=byteLength(chars[end]);if(size+b>3000) break;size+=b;end++;}
      if(end<chars.length){
        const floor=start+Math.floor((end-start)*0.7);
        for(let k=end-1;k>=floor;k--) if(/\s/u.test(chars[k])){end=k+1;break;}
      }
      const text=chars.slice(start,end).join("");
      if(text.trim()){
        chunks.push({ordinal:chunks.length,locator:segment.locator,text,searchText:normalize(text)});
        if(chunks.length>1000) fail("too_many_chunks");
      }
      start=end;
    }
  }
  if(!chunks.length) fail("no_chunks");
  return chunks;
}
export async function sha256Text(text:string):Promise<string>{
  if(typeof text!=="string"||byteLength(text)>500_000) fail("invalid_digest_input");
  const hash=await crypto.subtle.digest("SHA-256",utf8.encode(text));
  return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
export function validateCandidate(ctx:Context,c:Candidate,scope:Scope,now:number):void{
  assertContext(ctx);
  if(scope!=="local"&&scope!=="ai") fail("invalid_scope");
  if(!Number.isSafeInteger(now)||now<0) fail("invalid_clock");
  if(!c||c.tenantId!==ctx.tenantId||c.actorId!==ctx.actorId) fail("access_mismatch");
  if(![c.documentId,c.versionId,c.chunkId].every(identifier)||
    typeof c.title!=="string"||!c.title.trim()||byteLength(c.title)>400||
    typeof c.locator!=="string"||!c.locator.trim()||byteLength(c.locator)>200||
    typeof c.text!=="string"||!c.text.trim()||byteLength(c.text)>3000||
    !["institutional_reference","public_report","approved_fact"].includes(c.kind)||
    c.state!=="approved"||!Number.isSafeInteger(c.validFrom)||c.validFrom<0||c.validFrom>now||
    (c.validUntil!==null&&(!Number.isSafeInteger(c.validUntil)||c.validUntil<=now||c.validUntil<=c.validFrom))||
    ![0,1].includes(c.egress)) fail("invalid_candidate");
  if(scope==="ai"&&c.egress!==1) fail("egress_denied");
}
export function rank(ctx:Context,query:string,candidates:readonly Candidate[],scope:Scope,now:number):Candidate[]{
  assertContext(ctx);
  const terms=queryTerms(query);
  if(!Array.isArray(candidates)||candidates.length>200) fail("candidate_limit_refine_query");
  const seen=new Set<string>();
  const ranked=candidates.map(c=>{
    validateCandidate(ctx,c,scope,now);
    if(seen.has(c.chunkId)) fail("duplicate_chunk");
    seen.add(c.chunkId);
    const words=new Set(normalize(c.text).split(" "));
    const title=new Set(normalize(c.title).split(" "));
    const score=terms.reduce((sum,t)=>sum+(words.has(t)?3:0)+(title.has(t)?1:0),0);
    return {c,score,bodyMatch:terms.some(t=>words.has(t))};
  }).filter(x=>x.bodyMatch).sort((a,b)=>b.score-a.score||a.c.chunkId.localeCompare(b.c.chunkId));
  const out:Candidate[]=[];let bytes=0;
  const perDoc=new Map<string,number>();
  for(const {c} of ranked){
    if(out.length>=8) break;
    const count=perDoc.get(c.documentId)??0;
    const size=byteLength(c.text);
    if(count>=3||bytes+size>24000) continue;
    out.push({...c});bytes+=size;perDoc.set(c.documentId,count+1);
  }
  return out;
}
export function toCoreEvidence(ctx:Context,rows:readonly Candidate[],now:number):Evidence[]{
  if(rows.length>8) fail("evidence_limit");
  let size=0;const ids=new Set<string>();
  return rows.map(c=>{
    validateCandidate(ctx,c,"ai",now);
    size+=byteLength(c.text);
    if(size>24000||ids.has(c.chunkId)) fail("invalid_evidence_set");
    ids.add(c.chunkId);
    return {id:"memory:"+c.chunkId,tenantId:c.tenantId,version:c.versionId,kind:c.kind,text:c.text};
  });
}
