import {assertContext,queryTerms,rank,toCoreEvidence,type Context,type Candidate,type Scope,type Evidence} from "./engine";
export interface Statement {bind(...values:(string|number|null)[]):Statement; all<T>():Promise<{results:T[];success?:boolean}>}
export interface Database {prepare(sql:string):Statement}
// Only call from authenticated server. Membership and role checks are still required upstream.
// No unrestricted document listing or direct object store access.
export function searchStatement(ctx:Context,query:string,scope:Scope,now:number):{sql:string;args:(string|number)[]} | null{
  assertContext(ctx);
  if(!Number.isSafeInteger(now)||now<0||!["local","ai"].includes(scope)) throw new Error("invalid_scope_or_clock");
  const terms=queryTerms(query);
  if(!terms.length) return null;
  const filters=terms.map(()=>`instr(' ' || c.search_text || ' ', ?) > 0`).join(" OR ");
  return {sql:`SELECT d.tenant_id AS tenantId, g.actor_id AS actorId,
 d.id AS documentId, v.id AS versionId, c.id AS chunkId, d.title, c.locator,c.text,
 v.kind,v.state,v.valid_from AS validFrom,v.valid_until AS validUntil,v.egress
 FROM memory_grants g JOIN memory_documents d ON d.tenant_id=g.tenant_id AND d.id=g.document_id
 JOIN users u ON u.tenant_id=g.tenant_id AND u.id=g.actor_id AND u.status='active'
 JOIN tenants t ON t.id=d.tenant_id AND t.status='active'
 JOIN memory_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id
 JOIN memory_chunks c ON c.tenant_id=v.tenant_id AND c.version_id=v.id
 WHERE g.tenant_id=? AND g.actor_id=? AND (g.expires_at IS NULL OR g.expires_at>?)
 AND v.state='approved' AND v.approved_at<=? AND v.valid_from<=? AND (v.valid_until IS NULL OR v.valid_until>?)
 ${scope==="ai"?"AND v.egress=1 AND v.kind='institutional_reference'":""}
 AND (${filters}) ORDER BY c.id LIMIT 201`,
 args:[ctx.tenantId,ctx.actorId,now,now,now,now,...terms.map(t=>` ${t} `)]};
}
export async function searchMemory(db:Database,ctx:Context,query:string,scope:Scope,now=Date.now()):Promise<Candidate[]>{
  const stmt=searchStatement(ctx,query,scope,now);
  if(!stmt) return [];
  const result=await db.prepare(stmt.sql).bind(...stmt.args).all<Candidate>();
  if(result.success===false||!Array.isArray(result.results)) throw new Error("memory_query_failed");
  return rank(ctx,query,result.results,scope,now);
}
// Structurally compatible with OBS-008 Retrieval interface; no actual model calls.
export function coreRetrieval(db:Database,authorized: Context,clock:()=>number=Date.now):{search(ctx:Context,query:string):Promise<Evidence[]>}{
  return {async search(ctx,query){if(ctx.tenantId!==authorized.tenantId || ctx.actorId!==authorized.actorId) throw new Error("access_mismatch");const now=clock();return toCoreEvidence(ctx,await searchMemory(db,ctx,query,"ai",now),now);}};
}
