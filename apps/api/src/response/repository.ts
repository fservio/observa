import {productionInternal} from "../production";
import {requireSession} from "../auth";
import {HttpError} from "../http";
import type {Env} from "../types";
import {memoryAvailable} from "../memory/routes";
import {editorAvailable} from "../editor/route";
import type {Actor,Guard,Repository} from "./service";
import type {Event,Principal,Room} from "./engine";
import {APPEND_VALUES,INSERT_COLUMNS} from "./sql";

export type Session=Awaited<ReturnType<typeof requireSession>>;
export const preview=(env:Env)=>env.APP_ENV==="staging"&&env.RESPONSE_PREVIEW_ENABLED==="true"&&
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
export const available=(env:Env)=>preview(env)||(env.RESPONSE_PREVIEW_ENABLED!=="true"&&(env.APP_ENV==="staging"||productionInternal(env))&&
  env.RESPONSE_ENABLED==="true"&&env.RESPONSE_RELEASE_APPROVED==="true");
// The integrated CAS was exercised in loopback. Remote staging remains read-only pending sign-off.
export const writable=(env:Env)=>preview(env)&&env.RESPONSE_WRITE_ENABLED==="true";

const coordinator="('tenant_admin','platform_admin','operator')";
const contributor="('tenant_admin','platform_admin','operator','technician')";
const approver="('tenant_admin','platform_admin','director')";
const now="CAST(unixepoch('subsec')*1000 AS INTEGER)";
const certified=`i.status IN ('normalized','closed') AND i.confirmed_at IS NOT NULL AND i.confirmed_by IS NOT NULL
  AND trim(COALESCE(i.confirmation_source,''))<>'' AND julianday(i.confirmed_at)<=julianday('now')
  AND julianday(i.valid_until)>julianday('now') AND julianday(i.normalized_at)<=julianday('now')
  AND julianday(i.normalized_at)>=julianday(i.started_at)`;
const area=(user:string,incident:string)=>`EXISTS(SELECT 1 FROM atlas_service_grants g WHERE g.tenant_id=${incident}.tenant_id
  AND g.actor_id=${user} AND g.municipality_code=${incident}.municipality_code AND g.valid_from_ms<=${now}
  AND g.expires_at_ms>${now} AND g.history_from_ms<=unixepoch(${incident}.created_at,'subsec')*1000)`;

const scope=`WITH actor AS (
  SELECT u.id,u.tenant_id,u.role,u.can_approve FROM sessions h
  JOIN users u ON u.id=h.user_id AND u.status='active'
  JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
  WHERE h.id=? AND u.id=? AND u.tenant_id=? AND datetime(h.expires_at)>CURRENT_TIMESTAMP),
  incident AS (
    SELECT i.*, CASE WHEN ${certified} THEN 1 ELSE 0 END AS resolution,
      rr.seq AS room_seq,rr.result_status,rr.occurred_at AS last_event,rr.title AS room_title
    FROM actor a JOIN operational_incidents i ON i.tenant_id=a.tenant_id
    JOIN municipalities m ON m.ibge_code=i.municipality_code
    LEFT JOIN response_room_state rr ON rr.tenant_id=i.tenant_id AND rr.room_id=i.id
    WHERE i.municipality_code LIKE '22%' AND ${area("a.id","i")}
      AND (rr.room_id IS NULL OR rr.municipality_code=i.municipality_code)
      AND (rr.result_status IS NULL OR rr.result_status<>'closed' OR julianday(rr.occurred_at)>julianday('now','-180 days'))
      AND (? IS NULL OR i.id=?))`;

const evidence=`, proofs AS (
  SELECT 'incident:'||i.id AS id,CAST(i.version AS TEXT) AS version,i.title,
    'incident' AS source,i.resolution,NULL AS locator
  FROM incident i JOIN actor a ON a.tenant_id=i.tenant_id
  WHERE (i.resolution=1 OR EXISTS(SELECT 1 FROM editor_evidence e WHERE e.tenant_id=i.tenant_id AND e.actor_id=a.id
    AND e.id='incident:'||i.id AND e.version=CAST(i.version AS TEXT)))
  UNION ALL
  SELECT e.id,e.version,e.title,'memory',0,e.locator
  FROM incident i JOIN actor a ON a.tenant_id=i.tenant_id
  JOIN editor_evidence e ON e.tenant_id=i.tenant_id AND e.actor_id=a.id AND e.kind='institutional_reference'
  WHERE ?=1 AND EXISTS(SELECT 1 FROM atlas_memory_links l WHERE l.tenant_id=e.tenant_id AND l.version_id=e.version
    AND l.municipality_code=i.municipality_code)
  UNION ALL
  SELECT 'editor:'||d.draft_id,CAST(d.revision AS TEXT),d.title,'editor',0,NULL
  FROM incident i JOIN actor a ON a.tenant_id=i.tenant_id
  JOIN editor_current d ON d.tenant_id=i.tenant_id AND a.id IN(d.creator_id,d.assigned_reviewer)
  WHERE ?=1 AND d.status='approved' AND julianday(d.expires_at)>julianday('now')
    AND NOT EXISTS(SELECT 1 FROM editor_seals se WHERE se.tenant_id=d.tenant_id AND se.draft_id=d.draft_id)
    AND EXISTS(SELECT 1 FROM json_each(d.refs_json) j WHERE json_extract(j.value,'$.id')='incident:'||i.id)
    AND NOT EXISTS(SELECT 1 FROM json_each(d.refs_json) j WHERE NOT EXISTS (SELECT 1 FROM editor_evidence e
      WHERE e.tenant_id=d.tenant_id AND e.actor_id=a.id AND e.id=json_extract(j.value,'$.id')
      AND e.version=json_extract(j.value,'$.version') AND instr(e.text,json_extract(j.value,'$.quote'))>0)))`;

const eligibleMembers=`SELECT u.id,u.name,u.role FROM incident i JOIN users u ON u.tenant_id=i.tenant_id
  AND u.status='active' AND u.role IN ${contributor} WHERE ${area("u.id","i")}`;
const assignee=`(? IS NULL OR EXISTS(SELECT 1 FROM (${eligibleMembers}) m WHERE m.id=?))`;
const currentProofs=`NOT EXISTS(SELECT 1 FROM json_each(?) r WHERE NOT EXISTS(SELECT 1 FROM proofs p
  WHERE p.id=json_extract(r.value,'$.id') AND p.version=json_extract(r.value,'$.version')))
  AND (?=0 OR EXISTS(SELECT 1 FROM proofs p,json_each(?) r WHERE p.resolution=1
    AND p.id=json_extract(r.value,'$.id') AND p.version=json_extract(r.value,'$.version')))`;
const capabilities=`CASE
 WHEN ?='close' THEN a.can_approve=1 AND a.role IN ${approver}
   AND EXISTS(SELECT 1 FROM response_events e WHERE e.tenant_id=i.tenant_id AND e.room_id=i.id
      AND e.seq=i.room_seq AND e.kind='request_close' AND e.actor_id<>a.id)
 WHEN ?='decision' THEN a.role IN ${contributor}
 WHEN ?='complete' THEN a.role IN ${coordinator} OR (a.role IN ${contributor} AND a.id=(
   SELECT json_extract(e.payload_json,'$.assigneeId') FROM response_events e WHERE e.tenant_id=i.tenant_id AND e.room_id=i.id
    AND e.kind IN ('task','reassign') AND json_extract(e.payload_json,'$.taskId')=? ORDER BY e.seq DESC LIMIT 1))
 ELSE a.role IN ${coordinator} END`;

export class D1Response implements Repository {
  readonly actor:Actor;
  constructor(private readonly env:Env,private readonly auth:Session,
    private readonly request?:{nonce:string;digest:string}) {
    this.actor={tenantId:auth.user.tenantId,actorId:auth.user.id};
  }
  private args(room:string|null) {
    return [this.auth.sessionId,this.actor.actorId,this.actor.tenantId,room,room] as const;
  }
  private withScope(sql:string,room:string|null,...params:unknown[]) {
    return this.env.DB.prepare(scope+sql).bind(...this.args(room),...params);
  }
  private withProofs(sql:string,room:string,...params:unknown[]) {
    return this.env.DB.prepare(scope+evidence+sql).bind(...this.args(room),Number(memoryAvailable(this.env)),
      Number(editorAvailable(this.env)),...params);
  }
  private matches(actor:Actor) {
    return actor.actorId===this.actor.actorId&&actor.tenantId===this.actor.tenantId;
  }
  async principal(actor:Actor,room:string,incident?:string) {
    if(!this.matches(actor)||(incident&&incident!==room)) return null;
    const row=await this.withScope(`SELECT a.tenant_id AS tenantId,a.id AS actorId,(a.role IN ${coordinator}) AS coordinate,
      (a.role IN ${contributor}) AS contribute,(a.role IN ${approver} AND a.can_approve=1) AS approve
      FROM actor a JOIN incident i ON i.tenant_id=a.tenant_id WHERE (?=1 OR i.room_seq IS NOT NULL)`,room,Number(!!incident))
      .first<Principal>();
    return row?{...row,coordinate:!!row.coordinate,contribute:!!row.contribute,approve:!!row.approve}:null;
  }
  async history(actor:Actor,room:string) {
    if(!this.matches(actor)) return [];
    const rows=await this.withScope(`SELECT e.tenant_id AS tenantId,e.room_id AS roomId,e.seq,e.actor_id AS actorId,e.occurred_at AS at,
      e.payload_json AS payload FROM incident i JOIN response_events e ON e.tenant_id=i.tenant_id AND e.room_id=i.id ORDER BY e.seq LIMIT 2001`,room)
      .all<Omit<Event,"command">&{payload:string}>();
    return rows.results.map(({payload,...event})=>({...event,command:JSON.parse(payload) as Event["command"]}));
  }
  private guard(guard:Guard){
    const refs=JSON.stringify(guard.refs), member=guard.assigneeId??null;
    return [member,member,refs,Number(guard.verifiedResolution),refs] as const;
  }
  async check(actor:Actor,room:string,guard:Guard) {
    return this.matches(actor)&&guard.incidentId===room&&!!await this.withProofs(
      `SELECT 1 FROM incident i WHERE ${assignee} AND ${currentProofs}`,room,...this.guard(guard)).first();
  }
  async appendAtomic(actor:Actor,event:Event,expected:number,guard:Guard,status:Room["status"]) {
    if(!writable(this.env)||!this.request||!this.matches(actor)||event.actorId!==actor.actorId||event.tenantId!==actor.tenantId||guard.incidentId!==event.roomId)
      return false;
    const kind=event.command.kind, taskId="taskId" in event.command?event.command.taskId:null;
    const append=INSERT_COLUMNS.replace("payload_json)","payload_json,municipality_code,nonce,digest,result_status)");
    const write=this.withProofs(` ${append} SELECT ?,?,?,?,?,?,?,?,CASE WHEN ?=0 THEN i.municipality_code END,?,?,?
      FROM incident i JOIN actor a ON a.tenant_id=i.tenant_id
      WHERE (SELECT COALESCE(SUM(length(CAST(e.payload_json AS BLOB))),0)
        FROM response_events e WHERE e.tenant_id=i.tenant_id AND e.room_id=i.id)+?<=524288
      AND COALESCE(i.room_seq,0)=? AND (i.last_event IS NULL OR i.last_event<=?) AND (${capabilities})
      AND ${assignee} AND ${currentProofs}
      AND NOT EXISTS(SELECT 1 FROM response_events e WHERE e.tenant_id=i.tenant_id AND e.actor_id=a.id AND e.nonce=?)`,
      event.roomId,...APPEND_VALUES(event),expected,this.request.nonce,this.request.digest,status,new TextEncoder().encode(JSON.stringify(event.command)).length,expected,event.at,
      kind,kind,kind,taskId,...this.guard(guard),this.request.nonce);
    const audit=this.env.DB.prepare(`INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
      SELECT ?,?,?,?,'response',?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(),actor.tenantId,actor.actorId,"response."+kind,event.roomId,JSON.stringify({seq:event.seq,status}));
    const [result]=await this.env.DB.batch([write,audit]);
    return result.meta.changes===1;
  }
  async receipt(room:string) {
    if(!this.request) return null;
    const row=await this.withScope(`SELECT e.seq,e.result_status AS status,e.digest
      FROM incident i JOIN actor a ON a.tenant_id=i.tenant_id JOIN response_events e ON e.tenant_id=i.tenant_id
      AND e.room_id=i.id AND e.actor_id=a.id AND e.nonce=?`,room,this.request.nonce)
      .first<{seq:number;status:Room["status"];digest:string}>();
    if(row&&row.digest!==this.request.digest) throw new HttpError(409,"A chave já foi usada com outro comando.");
    return row?{seq:row.seq,status:row.status,replayed:true}:null;
  }
  async list() {
    return (await this.withScope(`SELECT i.id,i.title,i.municipality_code AS city,i.incident_type AS type,i.status AS incidentStatus,
      i.room_seq AS seq,i.result_status AS roomStatus,i.room_title AS roomTitle,(a.role IN ${coordinator}) AS canCreate
      FROM incident i JOIN actor a ON a.tenant_id=i.tenant_id ORDER BY i.room_seq IS NULL,i.created_at DESC,i.id LIMIT 100`,null).all()).results;
  }
  async metadata(room:string) {
    const [place,members,references,actors,playbooks]=await Promise.all([
      this.withScope(`SELECT i.id,i.title,i.status,i.incident_type AS type,i.municipality_code AS city,m.name AS cityName
        FROM incident i JOIN municipalities m ON m.ibge_code=i.municipality_code`,room).first<{
          id:string;title:string;status:string;type:string;city:string;cityName:string;
        }>(),
      this.withScope(` ${eligibleMembers} ORDER BY u.name,u.id LIMIT 100`,room).all(),
      this.withProofs(" SELECT id,version,title,source,resolution,locator FROM proofs ORDER BY resolution DESC,source,title LIMIT 60",room).all(),
      this.withScope(`SELECT DISTINCT u.id,u.name FROM incident i JOIN response_events e ON e.tenant_id=i.tenant_id AND e.room_id=i.id
        JOIN users u ON u.tenant_id=e.tenant_id AND u.id=e.actor_id ORDER BY u.name`,room).all(),
      this.withProofs(`SELECT DISTINCT p.category,p.approval_ref AS approval,b.version,b.title,v.document_id AS documentId,
        v.valid_until AS validUntil FROM proofs b JOIN actor a
        JOIN response_playbooks p ON p.tenant_id=a.tenant_id AND p.version_id=b.version
        JOIN memory_versions v ON v.tenant_id=p.tenant_id AND v.id=p.version_id
        WHERE b.source='memory' ORDER BY p.category,b.title LIMIT 30`,room).all(),
    ]);
    return {place,members:members.results,references:references.results,actors:actors.results,playbooks:playbooks.results};
  }
}
