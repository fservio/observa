import {assertContext,assertQuery,assertSpace,hybrid,toCore,type Context,type Candidate,type Scope,type Space} from "./engine";
// Server adapter must read authoritative ACL, versions, grant expiry and egress policy on every call.
// Vector search results are IDs only: never trust vector metadata as authorization.
export interface Repository {
  candidates(ctx:Context,query:string,scope:Scope,now:number):Promise<{rows:Candidate[];complete:boolean}>;
}
export interface QueryEmbedding {embed(ctx:Context,query:string):Promise<{space:Space;values:number[]}>}
export function createRetrieval(repo:Repository,space:Space,embedding:QueryEmbedding|null,clock:()=>number=Date.now,allowLocalEmbedding=false){
  assertSpace(space);
  return {
    async searchDetailed(ctx:Context,query:string,scope:Scope){
      assertContext(ctx);assertQuery(query);
      if(scope!=="local"&&scope!=="ai")throw Error("invalid_scope");
      const vec=(scope==="ai"||allowLocalEmbedding)&&embedding?await embedding.embed(ctx,query):null;
      // Refresh time and ACL after a potentially slow embedding request.
      const now=clock();
      if(vec&&(vec.space.model!==space.model||vec.space.revision!==space.revision||vec.space.dimensions!==space.dimensions))throw Error("space_mismatch");
      const c=await repo.candidates(ctx,query,scope,now);
      return hybrid(ctx,query,vec?.values??null,space,c.rows,scope,now,{complete:c.complete});
    }
  };
}
// OBS-008 has no field for partial coverage. Fail closed instead of hiding incomplete candidate retrieval.
export function coreRetrieval(repo:Repository,space:Space,embedding:QueryEmbedding|null,clock:()=>number=Date.now){
  const retrieval=createRetrieval(repo,space,embedding,clock);
  return {async search(ctx:Context,query:string){
    const r=await retrieval.searchDetailed(ctx,query,"ai");
    if(!r.complete||(r.mode==="hybrid"&&r.vectorCoverage!==null&&r.vectorCoverage<1))throw Error("incomplete_retrieval");
    // Reauthorize against current authoritative data after model latency, immediately before return.
    const now=clock();
    const fresh=await repo.candidates(ctx,query,"ai",now);
    if(!fresh.complete)throw Error("incomplete_retrieval");
    const byId=new Map(fresh.rows.map(c=>[c.id,c]));
    if(byId.size!==fresh.rows.length)throw Error("duplicate_id");
    for(const r0 of r.results){
      const f=byId.get(r0.candidate.id);
      if(!f||f.version!==r0.candidate.version||f.text!==r0.candidate.text||f.kind!==r0.candidate.kind)throw Error("evidence_changed");
      r0.candidate=f;
    }
    return toCore(ctx,r.results,now);
  }};
}
