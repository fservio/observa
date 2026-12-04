import type { AuthUser } from "../types";
import { HttpError } from "../http";
import {
  checkReview, importCoreResult, parseDraft, parseEdit, parseRefs, verifyRefs,
  type Evidence, type Format, type Ref, type Revision,
} from "./engine";

export type Session = { user: AuthUser; sessionId: string };
const editors = ["platform_admin", "tenant_admin", "operator"];
const reviewers = ["platform_admin", "tenant_admin", "director"];
export const canEdit = (user: AuthUser) => editors.includes(user.role);
export const canReview = (user: AuthUser) => reviewers.includes(user.role) && user.canApprove;

const actor = `WITH actor AS (
  SELECT u.id,u.tenant_id,u.name,u.role,u.can_approve FROM sessions s
  JOIN users u ON u.id=s.user_id AND u.status='active'
  JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
  WHERE s.id=? AND u.id=? AND u.tenant_id=? AND julianday(s.expires_at)>julianday('now')
  AND u.role IN ('platform_admin','tenant_admin','operator','director','technician')
)`;
const writeRole = "a.role IN ('platform_admin','tenant_admin','operator')";
const reviewRole = "a.can_approve=1 AND a.role IN ('platform_admin','tenant_admin','director')";
const visible = `(d.creator_id=a.id OR d.assigned_reviewer=a.id)
  AND julianday(d.expires_at)>julianday('now')
  AND NOT EXISTS(SELECT 1 FROM editor_seals s WHERE s.tenant_id=a.tenant_id AND s.draft_id=d.draft_id)`;

function sourceMatches(refs: string) {
  return `NOT EXISTS(SELECT 1 FROM json_each(${refs}) j WHERE NOT EXISTS(
    SELECT 1 FROM editor_evidence e WHERE e.tenant_id=a.tenant_id AND e.actor_id=a.id
    AND e.id=json_extract(j.value,'$.id') AND e.version=json_extract(j.value,'$.version')
    AND instr(e.text,json_extract(j.value,'$.quote'))>0))`;
}

function conflict() {
  return new HttpError(409, "A versão, as fontes ou as permissões mudaram. Atualize a minuta.", "editor_conflict");
}
function absent() {
  return new HttpError(404, "Minuta indisponível.", "editor_not_found");
}

export type Draft = { id:string; format:Format; title:string; creatorId:string; authorName:string; assignedReviewer:string|null;
  assignedName:string|null; status:"draft"|"approved"|"rejected"|"evidence_unavailable"; revision:number; createdAt:string };
type RevisionRow = {
  revision:number; body:string|null; refs:string|null; context:string|null; authorId:string; authorName:string;
  origin:Revision["origin"]; createdAt:string; available:number; decision:"approved"|"rejected"|null;
  reviewedAt:string|null; reviewerName:string|null; reason:string|null; checklist:string|null;
};
type Source = Evidence & {title:string; locator:string; validUntil:number|null};

export class EditorRepository {
  constructor(private readonly db: D1Database, private readonly session: Session) {}

  private query(sql:string, ...params:unknown[]) {
    const {sessionId,user}=this.session;
    return this.db.prepare(actor + sql).bind(sessionId,user.id,user.tenantId,...params);
  }

  private async change(write:D1PreparedStatement, action:string, id:string, metadata:object) {
    const {user}=this.session;
    const audit=this.db.prepare(`INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
      SELECT ?,?,?,?,'editor',?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(),user.tenantId,user.id,action,id,JSON.stringify(metadata));
    return (await this.db.batch([write,audit]))[0].meta.changes===1;
  }

  async capabilities() {
    const access=await this.query("SELECT role,can_approve AS approve FROM actor").first<{role:AuthUser["role"];approve:number}>();
    if(!access) throw new HttpError(401,"A sessão do Editor expirou.");
    const user={...this.session.user,role:access.role,canApprove:access.approve===1};
    const people=canEdit(user)?await this.query(`SELECT u.id,u.name FROM actor a JOIN users u
      ON u.tenant_id=a.tenant_id AND u.id<>a.id AND u.status='active' AND u.can_approve=1
      AND u.role IN ('platform_admin','tenant_admin','director') WHERE ${writeRole} ORDER BY u.name,u.id LIMIT 100`)
      .all<{id:string;name:string}>():{results:[]};
    return {canEdit:canEdit(user),canReview:canReview(user),reviewers:people.results};
  }

  private summary(where:string,...params:unknown[]) {
    return this.query(`SELECT d.draft_id AS id,d.format,d.title,d.creator_id AS creatorId,creator.name AS authorName,
      d.assigned_reviewer AS assignedReviewer,assigned.name AS assignedName,d.created_at AS createdAt,
      COALESCE(d.revision,0) AS revision,
      CASE WHEN d.status='approved' AND NOT (${sourceMatches("d.refs_json")}) THEN 'evidence_unavailable' ELSE d.status END AS status
      FROM actor a JOIN editor_current d ON d.tenant_id=a.tenant_id
      JOIN users creator ON creator.id=d.creator_id AND creator.tenant_id=a.tenant_id
      LEFT JOIN users assigned ON assigned.id=d.assigned_reviewer AND assigned.tenant_id=a.tenant_id
      WHERE ${visible} ${where}`, ...params);
  }

  async list() {
    return (await this.summary("ORDER BY d.created_at DESC,d.draft_id LIMIT 101").all<Draft>()).results;
  }

  async current(id:string) {
    const value=await this.summary("AND d.draft_id=?",id).first<Draft>();
    if(!value) throw absent();
    return value;
  }

  async detail(id:string) {
    const draft=await this.current(id);
    const rows=(await this.query(`SELECT r.revision,r.body,r.refs_json AS refs,r.context_json AS context,
      r.author_id AS authorId,author.name AS authorName,r.origin,r.created_at AS createdAt,
      (${sourceMatches("r.refs_json")} AND ${sourceMatches("r.context_json")}) AS available,
      v.decision,v.created_at AS reviewedAt,reviewer.name AS reviewerName,v.reason,v.checklist_json AS checklist
      FROM actor a JOIN editor_current d ON d.tenant_id=a.tenant_id
      JOIN editor_revisions r ON r.tenant_id=d.tenant_id AND r.draft_id=d.draft_id
      JOIN users author ON author.id=r.author_id AND author.tenant_id=a.tenant_id
      LEFT JOIN editor_decisions v ON v.tenant_id=r.tenant_id AND v.draft_id=r.draft_id AND v.revision=r.revision
      LEFT JOIN users reviewer ON reviewer.id=v.reviewer_id AND reviewer.tenant_id=a.tenant_id
      WHERE ${visible} AND d.draft_id=? AND COALESCE(d.revision,0)=? ORDER BY r.revision DESC`,
      id,draft.revision).all<RevisionRow>()).results;
    if (draft.revision && rows[0]?.revision!==draft.revision) throw conflict();
    if(!draft.revision) await this.current(id);
    if(rows[0]?.decision==="approved"&&!rows[0].available) draft.status="evidence_unavailable";
    return {draft, revisions:rows.map(({available,refs,context,body,decision,reason,checklist,...row})=>({
      ...row, body:available?body:null, refs:available&&refs?JSON.parse(refs) as Ref[]:[],
      context:available&&context?JSON.parse(context) as Ref[]:[], evidenceAvailable:!!available,
      decision:decision==="approved"&&!available?"evidence_unavailable":decision,
      reason: available?reason:null, checklist:available&&checklist?JSON.parse(checklist) as Record<string,boolean>:null,
    }))};
  }

  async create(raw:unknown, reviewer:string|null, nonce:string) {
    const {format,title}=parseDraft(raw);
    const id=crypto.randomUUID();
    const write=this.query(`INSERT INTO editor_drafts(tenant_id,id,creator_id,format,title,reviewer_id,create_nonce,created_at)
      SELECT a.tenant_id,?,a.id,?,?,?,?,CURRENT_TIMESTAMP FROM actor a WHERE ${writeRole} AND
      (? IS NULL OR EXISTS(SELECT 1 FROM users u WHERE u.id=? AND u.tenant_id=a.tenant_id AND u.id<>a.id AND
        u.status='active' AND u.can_approve=1 AND u.role IN ('platform_admin','tenant_admin','director')))
      ON CONFLICT(tenant_id,creator_id,create_nonce) DO NOTHING`,id,format,title,reviewer,nonce,reviewer,reviewer);
    if(await this.change(write,"editor.created",id,{format})) return {id};
    const previous=await this.query(`SELECT d.id FROM actor a JOIN editor_drafts d ON d.tenant_id=a.tenant_id AND d.creator_id=a.id
      WHERE ${writeRole} AND d.create_nonce=? AND d.format=? AND d.title=? AND (? IS NULL OR d.reviewer_id=?) AND julianday(d.expires_at)>julianday('now')
      AND NOT EXISTS(SELECT 1 FROM editor_seals s WHERE s.tenant_id=d.tenant_id AND s.draft_id=d.id)`,
      nonce,format,title,reviewer,reviewer).first<{id:string}>();
    if(!previous) throw conflict();
    return previous;
  }

  async assignReviewer(id:string, reviewerId:string) {
    const draft=await this.current(id);
    if(draft.creatorId!==this.session.user.id) throw absent();
    if(draft.assignedReviewer===reviewerId) return {assigned:true};
    const write=this.query(`UPDATE editor_drafts AS owned SET reviewer_id=?
      WHERE owned.id=? AND owned.reviewer_id IS NULL AND EXISTS(
        SELECT 1 FROM actor a JOIN editor_current d ON d.tenant_id=a.tenant_id AND d.draft_id=owned.id
        JOIN users u ON u.tenant_id=a.tenant_id AND u.id=? AND u.id<>a.id AND u.status='active'
          AND u.can_approve=1 AND u.role IN ('platform_admin','tenant_admin','director')
        WHERE owned.tenant_id=a.tenant_id AND d.creator_id=a.id AND ${writeRole} AND ${visible}
      )`,reviewerId,id,reviewerId);
    if(!await this.change(write,"editor.reviewer_assigned",id,{reviewerId}) &&
      (await this.current(id)).assignedReviewer!==reviewerId) throw conflict();
    return {assigned:true};
  }

  async sources(term:string, refs?:readonly Ref[]) {
    const exact=refs?"AND EXISTS (SELECT 1 FROM json_each(?) j WHERE e.id=json_extract(j.value,'$.id') AND e.version=json_extract(j.value,'$.version'))":
      "AND (instr(lower(e.title),lower(?))>0 OR instr(lower(e.text),lower(?))>0)";
    return (await this.query(`SELECT e.id,e.version,e.kind,e.tenant_id AS tenantId,e.text,e.title,e.locator,e.valid_until_ms AS validUntil
      FROM actor a JOIN editor_evidence e ON e.tenant_id=a.tenant_id AND e.actor_id=a.id
      WHERE 1=1 ${exact} ORDER BY e.title,e.id LIMIT 40`,...(refs?[JSON.stringify(refs)]:[term,term])).all<Source>()).results;
  }

  async assertWritable(id:string, expected:number) {
    if(!canEdit(this.session.user)) throw new HttpError(403,"Seu perfil não pode editar minutas.");
    const draft=await this.current(id);
    if(draft.creatorId!==this.session.user.id) throw absent();
    if(draft.revision!==expected || expected>=50) throw conflict();
    return draft;
  }

  private async append(id:string, expected:number, body:string, refs:Ref[], origin:Revision["origin"], context:Ref[]=[]) {
    await this.assertWritable(id,expected);
    const allRefs=parseRefs([...refs,...context.filter(item=>!refs.some(ref=>ref.id===item.id&&ref.version===item.version&&ref.quote===item.quote))]);
    verifyRefs(this.session.user.tenantId,allRefs,await this.sources("",allRefs));
    const write=this.query(`INSERT INTO editor_revisions(tenant_id,draft_id,revision,author_id,body,refs_json,origin,context_json,created_at)
      SELECT a.tenant_id,d.draft_id,?,a.id,?,?,?, ?,CURRENT_TIMESTAMP
      FROM actor a JOIN editor_current d ON d.tenant_id=a.tenant_id
      WHERE ${visible} AND d.draft_id=? AND d.creator_id=a.id AND ${writeRole}
        AND COALESCE(d.revision,0)=? AND ${sourceMatches("?")}`,
      expected+1,body,JSON.stringify(refs),origin,JSON.stringify(context),id,expected,JSON.stringify(allRefs));
    if(!await this.change(write,"editor.revised",id,{revision:expected+1, origin})) throw conflict();
    return {revision:expected+1};
  }

  async saveHuman(id:string, raw:unknown) {
    const v=parseEdit(raw);
    const current=(await this.detail(id)).revisions[0];
    if(current?.origin==="ai"&&!current.evidenceAvailable) throw conflict();
    return this.append(id,v.expectedRevision,v.body,v.refs,current?.origin??"human",current?.context);
  }

  async saveAI(id:string,expected:number,result:unknown,context:Ref[]) {
    const sources=await this.sources("",context);
    const v=importCoreResult(result,this.session.user.tenantId,sources);
    return this.append(id,expected,v.body,v.refs,v.origin,context);
  }

  async decide(id:string, raw:unknown) {
    const {draft,revisions}=await this.detail(id);
    const row=revisions[0];
    if(!row) throw conflict();
    const user=this.session.user;
    if(!canReview(user)||draft.assignedReviewer!==user.id) throw new HttpError(403,"A revisão exige o responsável designado.");
    const approved=(raw as {decision?:unknown})?.decision==="approved";
    if(approved&&row.origin!=="human") throw new HttpError(409,"A aprovação de minutas assistidas aguarda validação editorial.");
    const principal={tenantId:user.tenantId,actorId:user.id,canEdit:canEdit(user),canReview:canReview(user)};
    const v=checkReview(principal,draft.creatorId,{tenantId:user.tenantId,draftId:id,revision:row.revision,authorId:row.authorId,
      body:row.body??"",refs:row.refs,origin:row.origin},raw,approved?await this.sources("",row.refs):[]);
    const write=this.query(`INSERT INTO editor_decisions(tenant_id,draft_id,revision,reviewer_id,decision,reason,checklist_json,created_at)
      SELECT a.tenant_id,d.draft_id,d.revision,a.id,?,?,?,CURRENT_TIMESTAMP
      FROM actor a JOIN editor_current d ON d.tenant_id=a.tenant_id
      WHERE ${visible} AND ${reviewRole} AND d.assigned_reviewer=a.id AND d.creator_id<>a.id AND d.author_id<>a.id
      AND d.draft_id=? AND d.revision=? AND d.status='draft' AND (?='rejected' OR (d.origin='human'
        AND ${sourceMatches("d.refs_json")} AND EXISTS(SELECT 1 FROM json_each(d.refs_json) j
          WHERE json_extract(j.value,'$.id') LIKE 'incident:%')))`,
      v.decision,v.reason,JSON.stringify(v.checklist),id,v.revision,v.decision);
    if(!await this.change(write,"editor.decided",id,{revision:v.revision,decision:v.decision})) throw conflict();
    return {revision:v.revision,decision:v.decision};
  }

  async seal(id:string) {
    const draft=await this.current(id);
    if(draft.creatorId!==this.session.user.id) throw absent();
    const write=this.query(`INSERT INTO editor_seals(tenant_id,draft_id,actor_id,reason)
      SELECT a.tenant_id,d.draft_id,a.id,'withdrawn' FROM actor a JOIN editor_current d ON d.tenant_id=a.tenant_id
      WHERE ${visible} AND d.draft_id=? AND d.creator_id=a.id AND ${writeRole}`,id);
    if(!await this.change(write,"editor.sealed",id,{})) throw conflict();
    return {sealed:true};
  }
}
