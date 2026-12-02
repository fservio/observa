import type { AuthUser, Env } from "../types";
import { minimizePublicMessage } from "../ai-core/source";
import { access, current } from "../memory/documents";
import { checkVector, cacheKey, bytes, type Candidate, type Context, type Scope, type Space } from "./engine";
import type { Repository } from "./retrieval";

export const candidateLimit=200;
const geo = `EXISTS(SELECT 1 FROM atlas_memory_links link JOIN atlas_service_grants area
    ON area.tenant_id=link.tenant_id AND area.municipality_code=link.municipality_code
    WHERE link.tenant_id=d.tenant_id AND link.document_id=d.id AND link.version_id=v.id
      AND link.municipality_code=? AND link.reviewed_at_ms<=? AND area.actor_id=?
      AND area.valid_from_ms<=? AND area.expires_at_ms>?)`;

type Row = Omit<Candidate,"egress"> & {egress:number; documentId:string; title:string; locator:string;
  versionNo:number; key:string|null; valuesJson:string|null};
export type Record = Omit<Row,"key"|"valuesJson"|"egress"> & {egress:boolean; indexed:boolean};
function scopeSql(code:string|null) { return code ? " AND "+geo : ""; }

export class MemoryRepository implements Repository {
  constructor(private db:D1Database,private actor:AuthUser,private space:Space,private city:string|null=null,private loadVectors=true) {}
  private checked(ctx:Context) {
    if (ctx.actorId!==this.actor.id || ctx.tenantId!==this.actor.tenantId) throw new Error("access_mismatch");
  }

  private async rows(ctx:Context,scope:Scope,now:number,chunk?:string) {
    this.checked(ctx);
    const {results}=await this.db.prepare(`SELECT 'memory:'||c.id AS id,d.id AS documentId,d.title,c.locator,
        d.tenant_id AS tenantId,? AS actorId,v.id AS version,v.version_no AS versionNo,c.text,v.state,v.kind,v.egress,
        v.valid_from AS validFrom,v.valid_until AS validUntil,s.cache_key AS key,${this.loadVectors?"s.vector_json":"NULL"} AS valuesJson
      FROM memory_documents d JOIN memory_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id
      JOIN memory_chunks c ON c.tenant_id=v.tenant_id AND c.version_id=v.id
      LEFT JOIN semantic_vectors s ON s.tenant_id=c.tenant_id AND s.chunk_id=c.id AND s.version_id=v.id
        AND s.space_model=? AND s.space_revision=? AND s.dimensions=? AND v.egress=1
      WHERE d.tenant_id=? AND ${current} AND ${access} ${scopeSql(this.city)}
        ${scope==="ai" ? "AND v.egress=1 AND v.kind='institutional_reference'" : ""}
        ${chunk ? "AND c.id=?" : ""}
      ORDER BY d.id,v.version_no,c.ordinal LIMIT ${candidateLimit+1}`)
      .bind(ctx.actorId,this.space.model,this.space.revision,this.space.dimensions,ctx.tenantId,now,now,now,ctx.actorId,now,
        ...(this.city?[this.city,now,ctx.actorId,now,now]:[]),...(chunk?[chunk]:[])).all<Row>();
    return results;
  }

  async candidates(ctx:Context,_query:string,scope:Scope,now:number) {
    const rows=await this.rows(ctx,scope,now);
    const scoped=await Promise.all(rows.slice(0,candidateLimit).map(async ({key,valuesJson,egress,...row}):Promise<Record>=>{
      const input=minimizePublicMessage(row.text);
      const expected=key && input && bytes(input)<=3000 ? await cacheKey(ctx.tenantId,row.id,row.version,input,this.space) : null;
      let vector: Candidate["vector"];
      if (key && key===expected && valuesJson) {
        const values=JSON.parse(valuesJson) as number[];
        checkVector(values,this.space);
        vector={space:this.space,values};
      }
      return {...row,egress:egress===1,indexed:!!key && key===expected && (!this.loadVectors||!!vector),...(vector?{vector}:{})};
    }));
    return {rows:scoped,complete:rows.length<=candidateLimit};
  }

  async indexTarget(ctx:Context,chunk:string,now:number) {
    const [row]=await this.rows(ctx,"ai",now,chunk);
    if (!row) return null;
    const text=minimizePublicMessage(row.text);
    if (!text || bytes(text)>3000) return null;
    const key=await cacheKey(ctx.tenantId,row.id,row.version,text,this.space);
    return {id:chunk,version:row.version,text,key,cached:key===row.key};
  }

  async store(ctx:Context,target:NonNullable<Awaited<ReturnType<MemoryRepository["indexTarget"]>>>,values:number[],now:number) {
    this.checked(ctx);
    checkVector(values,this.space);
    const row=await this.db.prepare(`INSERT INTO semantic_vectors
      (tenant_id,chunk_id,version_id,space_model,space_revision,dimensions,cache_key,vector_json,stored_at)
      SELECT d.tenant_id,c.id,v.id,?,?,?,?,?,? FROM memory_documents d
      JOIN memory_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id
      JOIN memory_chunks c ON c.tenant_id=v.tenant_id AND c.version_id=v.id
      JOIN semantic_policy p ON p.tenant_id=d.tenant_id AND p.document_egress=1
      JOIN ai_core_tenant_settings a ON a.tenant_id=d.tenant_id AND a.enabled=1
      JOIN users u ON u.id=? AND u.tenant_id=d.tenant_id AND u.role='platform_admin' AND u.status='active'
      WHERE d.tenant_id=? AND c.id=? AND v.id=? AND v.egress=1 AND ${current} AND ${access} ${scopeSql(this.city)}
      ON CONFLICT(tenant_id,chunk_id,space_model,space_revision,dimensions) DO UPDATE
        SET version_id=excluded.version_id,cache_key=excluded.cache_key,vector_json=excluded.vector_json,stored_at=excluded.stored_at
      RETURNING chunk_id`).bind(this.space.model,this.space.revision,this.space.dimensions,target.key,JSON.stringify(values),now,
        ctx.actorId,ctx.tenantId,target.id,target.version,now,now,now,ctx.actorId,now,
        ...(this.city?[this.city,now,ctx.actorId,now,now]:[])).first();
    return !!row;
  }
}
