import {prepareEvidence,type Context,type Evidence} from "./core";
// Baseline lexical ranking, NOT a vector search or an access control mechanism.
// Caller must supply only authorized, current, egress-approved evidence from server-side ACL queries.
function terms(text:string):Set<string>{
  return new Set(text.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>=3));
}
export function rankAuthorized(ctx:Context, query:string, candidates:readonly Evidence[]):Evidence[]{
  const q=terms(query);
  if(candidates.length>200) throw new Error("candidate_limit");
  const scored=candidates.map(e=>{
    prepareEvidence(ctx,[e]);
    const words=terms(e.text);
    return {e,score:[...q].filter(w=>words.has(w)).length};
  }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||a.e.id.localeCompare(b.e.id));
  const result:Evidence[]=[];let size=0;
  for(const {e} of scored){const n=new TextEncoder().encode(e.text).length;if(result.length>=8||size+n>24000) continue;result.push(e);size+=n;}
  return prepareEvidence(ctx,result);
}
