import {productionInternal} from "../production";
import type {Env} from "../types";
import type {Session} from "../response/repository";
import {HttpError} from "../http";
import {memoryAvailable} from "../memory/routes";
import {dueStatus,type Actor,type Change,type Event,type State} from "./engine";
import type {Entry} from "./entries";
import type {Guard,Repository} from "./service";

const local=(env:Env)=>env.APP_ENV==="staging"&&
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
export const available=(env:Env)=>env.INSTITUTIONAL_ENABLED==="true"&&
  (local(env)||(productionInternal(env)&&env.INSTITUTIONAL_RELEASE_APPROVED==="true"));
export const writable=(env:Env)=>local(env)&&available(env)&&env.INSTITUTIONAL_WRITE_ENABLED==="true";
const admins="('tenant_admin','platform_admin')";
const workers="('tenant_admin','platform_admin','operator','technician')";
const now="CAST(unixepoch('subsec')*1000 AS INTEGER)";
const actorSql="SELECT u.id,u.tenant_id,u.role FROM sessions s JOIN users u ON u.id=s.user_id AND u.status='active' "
  +"JOIN tenants t ON t.id=u.tenant_id AND t.status='active' WHERE s.id=? AND u.id=? AND u.tenant_id=? AND datetime(s.expires_at)>CURRENT_TIMESTAMP";
const common=`
  WITH actor AS (${actorSql}), scope AS (
    SELECT a.id AS actor_id,a.role,a.tenant_id,g.municipality_code,g.history_from_ms
    FROM actor a JOIN atlas_service_grants g ON g.actor_id=a.id AND g.tenant_id=a.tenant_id
    JOIN municipalities m ON m.ibge_code=g.municipality_code
    WHERE g.municipality_code=? AND g.municipality_code LIKE '22%' AND g.valid_from_ms<=${now} AND g.expires_at_ms>${now}),
  proofs AS (
    SELECT DISTINCT e.id,e.version,e.title,e.locator,v.document_id AS documentId
    FROM scope s JOIN editor_evidence e ON e.tenant_id=s.tenant_id AND e.actor_id=s.actor_id
    JOIN memory_versions v ON v.tenant_id=e.tenant_id AND v.id=e.version
    WHERE ?=1 AND e.kind='institutional_reference'
    AND EXISTS(SELECT 1 FROM atlas_memory_links l WHERE l.tenant_id=e.tenant_id AND l.version_id=e.version
      AND l.municipality_code=s.municipality_code)),
  historical_proofs AS (
    SELECT id,version,title,locator,documentId FROM proofs
    UNION ALL
    SELECT DISTINCT 'memory:'||c.id,v.id,d.title,c.locator,d.id
    FROM scope s JOIN memory_versions v ON v.tenant_id=s.tenant_id AND v.state='superseded'
    JOIN memory_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
    JOIN memory_chunks c ON c.tenant_id=v.tenant_id AND c.version_id=v.id
    JOIN atlas_memory_links l ON l.tenant_id=v.tenant_id AND l.version_id=v.id AND l.municipality_code=s.municipality_code
    WHERE EXISTS(SELECT 1 FROM proofs p WHERE p.documentId=d.id)),
  head AS (
    SELECT r.* FROM scope s JOIN institutional_records r ON r.tenant_id=s.tenant_id AND r.municipality_code=s.municipality_code
    WHERE r.revision=(SELECT MAX(x.revision) FROM institutional_records x WHERE x.tenant_id=r.tenant_id AND x.id=r.id)
      AND EXISTS(SELECT 1 FROM institutional_records x WHERE x.tenant_id=r.tenant_id AND x.id=r.id AND x.revision=1 AND x.recorded_ms>=s.history_from_ms)),
  current_entry AS (
    SELECT r.* FROM head r WHERE r.archived=0 AND (json_extract(r.payload,'$.validUntil') IS NULL OR json_extract(r.payload,'$.validUntil')>${now})
      AND EXISTS(SELECT 1 FROM proofs p WHERE p.id=r.ref_id AND p.version=r.ref_version)),
  visible_entry AS (
    SELECT e.* FROM current_entry e WHERE
      (e.parent_id IS NULL OR EXISTS(SELECT 1 FROM current_entry i WHERE i.id=e.parent_id AND i.kind='institution'))
      AND (e.kind<>'relation' OR EXISTS(SELECT 1 FROM current_entry i WHERE i.id=json_extract(e.payload,'$.relatedId') AND i.kind='institution'))),
  incidents AS (
    SELECT i.* FROM scope s JOIN operational_incidents i ON i.tenant_id=s.tenant_id AND i.municipality_code=s.municipality_code
    WHERE unixepoch(i.created_at,'subsec')*1000>=s.history_from_ms),
  commitments AS (
    SELECT c.* FROM scope s JOIN institutional_commitment_state c ON c.tenant_id=s.tenant_id AND c.municipality_code=s.municipality_code
    WHERE c.created_ms>=s.history_from_ms AND (c.kind IN ('create','reopen') OR c.last_ms>${now}-15552000000)
      AND EXISTS(SELECT 1 FROM visible_entry i WHERE i.id=c.institution_id AND i.kind='institution')
      AND (c.meeting_id IS NULL OR EXISTS(SELECT 1 FROM visible_entry m WHERE m.id=c.meeting_id AND m.kind='meeting' AND m.parent_id=c.institution_id))
      AND EXISTS(SELECT 1 FROM proofs p WHERE p.id=c.ref_id AND p.version=c.ref_version))`;

type RequestKey={nonce:string;digest:string};
type Source={title:string;locator:string;documentId:string};
type EntryRow={id:string;revision:number;recordedAt:number;payload:string};
type CommitmentRow={id:string;seq:number;kind:Change["kind"];lastAt:number;payload:string;owner:string};
const safePayload=(alias:string)=>"CASE WHEN "+alias+".kind='meeting' AND NOT EXISTS(SELECT 1 FROM incidents i WHERE i.id=json_extract("+alias+".payload,'$.incidentId')) "
  +"THEN json_set("+alias+".payload,'$.incidentId',NULL) ELSE "+alias+".payload END";
const rootSeq="(SELECT COALESCE(MAX(seq),0) FROM institutional_events e WHERE e.tenant_id=s.tenant_id AND e.commitment_id=?)";
const commitGuard=`
  AND EXISTS(SELECT 1 FROM visible_entry i WHERE i.id=? AND i.kind='institution')
  AND (? IS NULL OR EXISTS(SELECT 1 FROM visible_entry m WHERE m.id=? AND m.kind='meeting' AND m.parent_id=?))
  AND EXISTS(SELECT 1 FROM users u JOIN atlas_service_grants g ON g.tenant_id=u.tenant_id AND g.actor_id=u.id
    WHERE u.tenant_id=s.tenant_id AND u.id=? AND u.status='active' AND u.role IN ${workers}
    AND g.municipality_code=s.municipality_code AND g.valid_from_ms<=${now} AND g.expires_at_ms>${now}
    AND g.history_from_ms<=COALESCE((SELECT c.created_ms FROM commitments c WHERE c.commitment_id=?),${now}))
  AND NOT EXISTS(SELECT 1 FROM json_each(?) r WHERE NOT EXISTS(SELECT 1 FROM proofs p
    WHERE p.id=json_extract(r.value,'$.id') AND p.version=json_extract(r.value,'$.version')))`;
const canWrite="(s.role IN "+admins+" OR (s.role IN ('operator','technician') AND s.actor_id=? AND ?='complete'))";

export class InstitutionalRepository implements Repository {
  readonly actor:Actor;
  constructor(private readonly env:Env,private readonly auth:Session,readonly city:string,private readonly key?:RequestKey){
    this.actor={tenantId:auth.user.tenantId,actorId:auth.user.id};
  }
  private authArgs(){return [this.auth.sessionId,this.actor.actorId,this.actor.tenantId] as const;}
  private scoped(sql:string,...params:unknown[]){
    return this.env.DB.prepare(common+sql).bind(...this.authArgs(),this.city,Number(memoryAvailable(this.env)),...params);
  }
  private matches(actor:Actor){return actor.tenantId===this.actor.tenantId&&actor.actorId===this.actor.actorId;}
  async cities(){
    const rows=await this.env.DB.prepare(`WITH actor AS (${actorSql}) SELECT DISTINCT m.ibge_code AS code,m.name FROM actor a
      JOIN atlas_service_grants g ON g.actor_id=a.id AND g.tenant_id=a.tenant_id JOIN municipalities m ON m.ibge_code=g.municipality_code
      WHERE m.ibge_code LIKE '22%' AND g.valid_from_ms<=${now} AND g.expires_at_ms>${now} ORDER BY m.name`)
      .bind(...this.authArgs()).all<{code:string;name:string}>();
    return rows.results;
  }
  async access(){
    const state=await this.scoped(" SELECT (role IN "+admins+") AS manage FROM scope").first<{manage:number}>();
    return state?{manage:!!state.manage}:null;
  }
  async options(manage:boolean){
    const [refs,owners,incidents]=await Promise.all([
      this.scoped(" SELECT id,version,title,locator,documentId FROM proofs ORDER BY title,id,version LIMIT 151").all(),
      this.scoped(` SELECT u.id,u.name FROM scope s JOIN users u ON u.tenant_id=s.tenant_id AND u.status='active' AND u.role IN ${workers}
        JOIN atlas_service_grants g ON g.tenant_id=s.tenant_id AND g.actor_id=u.id AND g.municipality_code=s.municipality_code
        WHERE g.valid_from_ms<=${now} AND g.expires_at_ms>${now} AND (?=1 OR u.id=s.actor_id) ORDER BY u.name,u.id LIMIT 151`,Number(manage)).all(),
      this.scoped(" SELECT id,title FROM incidents WHERE ?=1 ORDER BY created_at DESC,id LIMIT 151",Number(manage)).all(),
    ]);
    return {refs:refs.results.slice(0,150),owners:owners.results.slice(0,150),incidents:incidents.results.slice(0,150),
      truncated:[refs,owners,incidents].some(x=>x.results.length>150)};
  }
  async directory(from:number,to:number,asOf:number){
    const [entries,commitments]=await Promise.all([
      this.scoped(" SELECT id,revision,recorded_ms AS recordedAt,"+safePayload("e")+" AS payload FROM visible_entry e "
        +"WHERE kind<>'meeting' OR (json_extract(payload,'$.start')<? AND json_extract(payload,'$.end')>?) "
        +"ORDER BY kind,recorded_ms DESC,id LIMIT 151",to,from).all<EntryRow>(),
      this.scoped(" SELECT c.commitment_id AS id,c.seq,c.kind,c.last_ms AS lastAt,c.payload,u.name AS owner "
        +"FROM commitments c JOIN users u ON u.tenant_id=c.tenant_id AND u.id=c.owner_id ORDER BY c.last_ms DESC,c.commitment_id LIMIT 151").all<CommitmentRow>(),
    ]);
    const queue=commitments.results.slice(0,150).map(({payload,kind,seq,lastAt,...row})=>{
      const change=JSON.parse(payload) as Extract<Change,{kind:"create"}>;
      const item:State={record:change.record,seq,lastAt,status:kind==="complete"?"completed":kind==="cancel"?"cancelled":"open"};
      return {...row,...item,due:dueStatus(item,asOf)};
    });
    return {entries:entries.results.slice(0,150).map(({payload,...row})=>({...row,entry:JSON.parse(payload) as Entry})),
      commitments:queue,truncated:entries.results.length>150||commitments.results.length>150};
  }
  async entryHistory(recordId:string,before:number){
    const rows=await this.scoped(` SELECT r.id,r.revision,r.recorded_ms AS recordedAt,${safePayload("r")} AS payload,
      p.title AS sourceTitle,p.locator,p.documentId FROM visible_entry v
      JOIN institutional_records r ON r.tenant_id=v.tenant_id AND r.id=v.id JOIN scope s ON s.tenant_id=r.tenant_id
      JOIN historical_proofs p ON p.id=r.ref_id AND p.version=r.ref_version
      WHERE r.id=? AND r.recorded_ms>=s.history_from_ms AND r.revision<?
      ORDER BY r.revision DESC LIMIT 41`,recordId,before).all<EntryRow&{sourceTitle:string;locator:string;documentId:string}>();
    return {items:rows.results.slice(0,40).map(({payload,sourceTitle,locator,documentId,...row})=>({...row,
      source:{title:sourceTitle,locator,documentId},entry:JSON.parse(payload) as Entry})),
      next:rows.results.length>40?rows.results[39].revision:null};
  }
  async commitmentLog(recordId:string,before:number){
    const rows=await this.scoped(` SELECT e.seq,e.kind,e.occurred_ms AS at,u.name AS actor,e.payload,
      p.title AS sourceTitle,p.locator,p.documentId
      FROM commitments c JOIN institutional_events e ON e.tenant_id=c.tenant_id AND e.commitment_id=c.commitment_id
      JOIN users u ON u.tenant_id=e.tenant_id AND u.id=e.actor_id
      LEFT JOIN historical_proofs p ON p.id=e.ref_id AND p.version=e.ref_version
      WHERE c.commitment_id=? AND e.seq<? ORDER BY e.seq DESC LIMIT 41`,recordId,before)
      .all<{seq:number;kind:Change["kind"];at:number;actor:string;payload:string;sourceTitle:string|null;locator:string;documentId:string}>();
    return {items:rows.results.slice(0,40).map(({payload,sourceTitle,locator,documentId,...row})=>{
      const change=JSON.parse(payload) as Change;
      const source:Source|null=sourceTitle?{title:sourceTitle,locator,documentId}:null;
      return {...row,referenceAvailable:!!source,source,reason:source&&change.kind!=="create"?change.reason:null,
        ref:source?(change.kind==="create"?change.record.origin:change.ref):null};
    }),next:rows.results.length>40?rows.results[39].seq:null};
  }
  async history(actor:Actor,recordId:string){
    if(!this.matches(actor))return null;
    const rows=await this.scoped(` SELECT e.tenant_id AS tenantId,e.commitment_id AS id,e.seq,e.actor_id AS actorId,e.occurred_ms AS at,e.payload
      FROM commitments c JOIN institutional_events e ON e.tenant_id=c.tenant_id AND e.commitment_id=c.commitment_id
      WHERE c.commitment_id=? ORDER BY e.seq`,recordId).all<Omit<Event,"change">&{payload:string}>();
    if(!rows.results.length&&!await this.access())return null;
    return rows.results.map(({payload,...row})=>({...row,change:JSON.parse(payload) as Change}));
  }
  private guardArgs(recordId:string,guard:Guard){
    return [guard.institutionId,guard.meetingId,guard.meetingId,guard.institutionId,guard.ownerId,recordId,JSON.stringify(guard.refs)] as const;
  }
  async check(actor:Actor,recordId:string,guard:Guard){
    return this.matches(actor)&&!!await this.scoped(" SELECT 1 FROM scope s WHERE "+canWrite+commitGuard,
      guard.ownerId,guard.operation,...this.guardArgs(recordId,guard)).first();
  }
  private async write(statement:D1PreparedStatement,action:string,entityId:string,metadata:object){
    const audit=this.env.DB.prepare("INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json) "
      +"SELECT ?,?,?,?,'institutional',?,? WHERE changes()=1")
      .bind(crypto.randomUUID(),this.actor.tenantId,this.actor.actorId,"institutional."+action,entityId,JSON.stringify(metadata));
    const [result]=await this.env.DB.batch([statement,audit]);
    return result.meta.changes===1;
  }
  async appendAtomic(actor:Actor,event:Event,expected:number,guard:Guard){
    if(!writable(this.env)||!this.key||!this.matches(actor)||event.actorId!==actor.actorId||event.tenantId!==actor.tenantId||event.change.kind!==guard.operation)
      return false;
    const payload=JSON.stringify(event.change),source=event.change.kind==="create"?event.change.record.origin:event.change.ref;
    const sql=` INSERT INTO institutional_events(tenant_id,commitment_id,seq,municipality_code,institution_id,meeting_id,owner_id,actor_id,
      occurred_ms,kind,payload,ref_id,ref_version,nonce,digest) SELECT s.tenant_id,?,?,s.municipality_code,?,?,?,s.actor_id,?,?,?,?,?,?,?
      FROM scope s WHERE ${canWrite} AND ${rootSeq}=?
      AND (?=0 OR EXISTS(SELECT 1 FROM commitments c WHERE c.commitment_id=? AND c.seq=? AND c.last_ms<=?))
      AND NOT EXISTS(SELECT 1 FROM institutional_events e WHERE e.tenant_id=s.tenant_id AND e.actor_id=s.actor_id AND e.nonce=?)
      AND (SELECT COALESCE(SUM(length(CAST(e.payload AS BLOB))),0) FROM institutional_events e
        WHERE e.tenant_id=s.tenant_id AND e.commitment_id=?)+?<=524288 ${commitGuard}`;
    return this.write(this.scoped(sql,event.id,event.seq,guard.institutionId,guard.meetingId,guard.ownerId,event.at,event.change.kind,
      payload,source.id,source.version,this.key.nonce,this.key.digest,guard.ownerId,guard.operation,event.id,expected,
      expected,event.id,expected,event.at,this.key.nonce,event.id,new TextEncoder().encode(payload).length,...this.guardArgs(event.id,guard)),
      event.change.kind,event.id,{seq:event.seq});
  }
  async saveEntry(recordId:string,revision:number,entry:Entry){
    if(!this.key||!writable(this.env))return false;
    const target="relatedId" in entry?entry.relatedId:null;
    const targetKind=entry.kind==="act"?"act":"institution", effect=entry.kind==="act"?entry.effect:null;
    const incident="incidentId" in entry?entry.incidentId:null;
    const sql=` INSERT INTO institutional_records(tenant_id,id,revision,municipality_code,kind,parent_id,actor_id,recorded_ms,archived,
      ref_id,ref_version,nonce,digest,payload) SELECT s.tenant_id,?,?,s.municipality_code,?,?,s.actor_id,${now},?,?,?,?,?,?
      FROM scope s WHERE s.role IN ${admins}
      AND (SELECT COALESCE(MAX(r.revision),0) FROM institutional_records r WHERE r.tenant_id=s.tenant_id AND r.id=?)=?
      AND (?=1 OR EXISTS(SELECT 1 FROM head r WHERE r.id=? AND r.revision=? AND r.kind=? AND r.parent_id IS ?
        AND (r.kind<>'act' OR (json_extract(r.payload,'$.actKind')=? AND json_extract(r.payload,'$.number')=?))))
      AND (?<>1 OR ?<>'act' OR NOT EXISTS(SELECT 1 FROM institutional_records r WHERE r.tenant_id=s.tenant_id
        AND r.revision=1 AND r.kind='act' AND r.parent_id=? AND json_extract(r.payload,'$.actKind')=?
        AND json_extract(r.payload,'$.number') COLLATE NOCASE=?))
      AND EXISTS(SELECT 1 FROM proofs p WHERE p.id=? AND p.version=?)
      AND (? IS NULL OR EXISTS(SELECT 1 FROM visible_entry i WHERE i.id=? AND i.kind='institution'))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM visible_entry i WHERE i.id=? AND i.kind=? AND
        (? IS NULL OR (?='origin' AND json_extract(i.payload,'$.actKind')='proposal')
        OR (? IN ('amends','revokes') AND json_extract(i.payload,'$.actKind') IN ('norm','decision')))))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM incidents i WHERE i.id=?))
      AND NOT EXISTS(SELECT 1 FROM institutional_records r WHERE r.tenant_id=s.tenant_id AND r.actor_id=s.actor_id AND r.nonce=?)`;
    return this.write(this.scoped(sql,recordId,revision,entry.kind,entry.institutionId,Number(entry.archived),
      entry.ref.id,entry.ref.version,this.key.nonce,this.key.digest,JSON.stringify(entry),recordId,revision-1,revision,recordId,revision-1,entry.kind,
      entry.institutionId,entry.kind==="act"?entry.actKind:null,entry.kind==="act"?entry.number:null,revision,entry.kind,entry.institutionId,
      entry.kind==="act"?entry.actKind:null,entry.kind==="act"?entry.number:null,entry.ref.id,entry.ref.version,
      entry.institutionId,entry.institutionId,target,target,targetKind,effect,effect,effect,incident,incident,this.key.nonce),
      "record",recordId,{revision,kind:entry.kind,archived:entry.archived});
  }
  async context(response:boolean,sentinel:boolean){
    const refs=", linked AS (SELECT DISTINCT i.tenant_id,i.id FROM visible_entry e JOIN incidents i "
      +"ON e.tenant_id=i.tenant_id AND i.id=json_extract(e.payload,'$.incidentId') WHERE e.kind='meeting')";
    const rows=await this.scoped(refs+" SELECT l.id,CASE WHEN ?=1 AND r.result_status<>'closed' THEN l.id END AS responseRoom,"
      +"CASE WHEN ?=1 THEN (SELECT COUNT(DISTINCT a.id) FROM sentinel_alerts a JOIN cases c ON c.tenant_id=a.tenant_id AND c.id=a.case_id "
      +"JOIN case_mentions cm ON cm.case_id=c.id JOIN mention_incident_links li ON li.tenant_id=c.tenant_id AND li.mention_id=cm.mention_id "
      +"JOIN scope s ON s.tenant_id=c.tenant_id AND s.municipality_code=c.municipality_code "
      +"WHERE a.tenant_id=l.tenant_id AND li.incident_id=l.id AND a.closed_at IS NULL AND c.merged_into IS NULL "
      +"AND unixepoch(a.opened_at,'subsec')*1000>=s.history_from_ms) END AS alerts "
      +"FROM linked l LEFT JOIN response_room_state r ON r.tenant_id=l.tenant_id AND r.room_id=l.id "
      +"AND r.municipality_code=(SELECT municipality_code FROM scope) ORDER BY l.id LIMIT 100",Number(response),Number(sentinel))
      .all<{id:string;responseRoom:string|null;alerts:number|null}>();
    return rows.results;
  }
  async receipt(recordId:string,kind:"record"|"commitment"){
    if(!this.key)return null;
    const match=kind==="record"?
      "institutional_records e ON e.tenant_id=s.tenant_id AND e.municipality_code=s.municipality_code AND e.recorded_ms>=s.history_from_ms WHERE e.id=?":
      "institutional_events e ON e.tenant_id=s.tenant_id AND e.municipality_code=s.municipality_code AND e.occurred_ms>=s.history_from_ms "
      +"JOIN commitments c ON c.tenant_id=e.tenant_id AND c.commitment_id=e.commitment_id WHERE e.commitment_id=?";
    const row=await this.scoped(" SELECT e."+(kind==="record"?"revision":"seq")+" AS revision,e.digest FROM scope s JOIN "+match+
      " AND e.actor_id=s.actor_id AND e.nonce=?",recordId,this.key.nonce).first<{revision:number;digest:string}>();
    if(row&&this.key.digest!==row.digest)throw new HttpError(409,"A chave já foi utilizada com outro comando.");
    return row?{revision:row.revision,replayed:true}:null;
  }
}
