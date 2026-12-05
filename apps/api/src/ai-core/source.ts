import { terms as tokens } from "../semantic/engine";
import type { AuthUser, Env } from "../types";
import { HttpError } from "../http";
import { rankAuthorized } from "./retrieval";
import type { Context, Evidence } from "./core";

interface ApprovedRow {
  id: string;
  version: number;
  link_version: number;
  public_message: string;
  valid_until: string;
}

export function minimizePublicMessage(value: string) {
  return value
    .replace(/[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, "[e-mail omitido]")
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}[-. ]?\d{2}\b/gu, "[documento omitido]")
    .replace(/(?:\+55\s*)?(?:\(\d{2}\)\s*|\b\d{2}\s+)?\b\d{4,5}[- ]?\d{4}\b/gu, "[contato omitido]")
    .replace(/https?:\/\/\S+/giu, "[link omitido]")
    .trim();
}

export async function evidenceForMention(env: Env, user: AuthUser, mentionId: string) {
  // No mention bodies, author fields, private confirmation source or incident title is selected.
  const row = await env.DB.prepare(`SELECT i.id, i.version, l.version AS link_version,
    i.public_message, i.valid_until
    FROM mentions m JOIN mention_incident_links l ON l.mention_id = m.id AND l.tenant_id = m.tenant_id
    JOIN operational_incidents i ON i.id = l.incident_id AND i.tenant_id = l.tenant_id
      AND m.municipality_code = i.municipality_code
    JOIN users u ON u.id = ? AND u.tenant_id = m.tenant_id AND u.status = 'active'
      AND u.role IN ('platform_admin', 'tenant_admin', 'operator')
    WHERE m.id = ? AND m.tenant_id = ? AND m.status <> 'dismissed'
      AND i.status IN ('confirmed', 'in_progress', 'normalized')
      AND i.confirmed_by IS NOT NULL AND i.confirmed_at IS NOT NULL
      AND datetime(i.valid_until) > CURRENT_TIMESTAMP AND trim(i.public_message) <> ''
    LIMIT 1`).bind(user.id, mentionId, user.tenantId).first<ApprovedRow>();
  if (!row) return [];
  const text = minimizePublicMessage(row.public_message);
  if (!text || new TextEncoder().encode(text).length > 8000) return [];
  return [{
    id: row.id, tenantId: user.tenantId, version: `${row.version}:${row.link_version}`,
    kind: "approved_fact" as const, text, validUntil: row.valid_until,
  }];
}


interface PublicReportRow {
  id: string;
  title: string | null;
  canonical_url: string;
  evidence_json: string;
  source_name: string;
  municipality: string | null;
  observed_at: string;
  kind_label: string;
}

const reportFields = `m.id, m.title, m.canonical_url,
    (SELECT json_group_array(quote) FROM (
      SELECT DISTINCT trim(e.value, ' "“”' || char(9) || char(10) || char(13)) AS quote
      FROM json_each(CASE WHEN json_valid(m.classification_evidence_json) THEN m.classification_evidence_json ELSE '[]' END) e
      WHERE e.type='text' AND length(quote) BETWEEN 12 AND 260
        AND (instr(lower(m.content), lower(quote)) > 0 OR instr(lower(m.title), lower(quote)) > 0)
      LIMIT 2
    )) AS evidence_json, s.name AS source_name, m.municipality,
    COALESCE(m.published_at,m.captured_at) AS observed_at,
    CASE m.classification_kind WHEN 'complaint' THEN 'reclamação reclamações' WHEN 'question' THEN 'dúvida dúvidas'
      WHEN 'praise' THEN 'elogio elogios' ELSE 'notícia notícias' END AS kind_label`;
const reportFrom = ` FROM mentions m
    JOIN historical_recovery_items r ON r.mention_id=m.id AND r.tenant_id=m.tenant_id AND r.content_hash=m.content_hash
      AND r.state='completed' AND r.outcome='classified'
    JOIN sources s ON s.id=m.source_id AND s.tenant_id=m.tenant_id AND s.deleted_at IS NULL
    JOIN users u ON u.id=? AND u.tenant_id=m.tenant_id AND u.status='active'
      AND u.role IN ('platform_admin','tenant_admin','operator')
    WHERE m.tenant_id=? AND m.status<>'dismissed' AND m.classification_status='completed'
      AND m.relevance_score>=0.6 AND m.classification_kind IN ('complaint','news','question','praise')
      AND m.canonical_url IS NOT NULL AND json_valid(m.classification_evidence_json)`;

async function reportFromRow(row: PublicReportRow, tenantId: string) {
  const url = URL.canParse(row.canonical_url) ? new URL(row.canonical_url) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return null;
  const quotes: unknown = JSON.parse(row.evidence_json);
  if (!Array.isArray(quotes)) return null;
  const text = [...new Set(quotes.flatMap((value: unknown) => {
    if (typeof value !== "string") return [];
    const quote = value.trim().replace(/^["“”]+|["“”]+$/gu, "").trim();
    return quote.length >= 12 && quote.length <= 260
      ? [minimizePublicMessage(quote).replace(/(?<!\w)@[\w.]{2,30}/gu, "[perfil omitido]")] : [];
  }))].filter(Boolean).slice(0, 2).join("\n");
  if (!text) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([url.href, row.title, text])));
  const version = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  return { id: "report-" + row.id, version, kind: "public_report" as const, tenantId, text,
    title: row.title ?? "Publicação monitorada", municipality:row.municipality, url: url.href, validUntil: null };
}

export async function publicReportForMention(env: Env, user: AuthUser, mentionId: string) {
  const row = await env.DB.prepare("SELECT "+reportFields+reportFrom+" AND m.id=? LIMIT 1")
    .bind(user.id,user.tenantId,mentionId).first<PublicReportRow>();
  return row ? reportFromRow(row,user.tenantId) : null;
}

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
// Fold Portuguese accents before the bounded D1 candidate lookup. All search terms are bound values.
const searchable = [..."áàâãéêíóôõúüç"].reduce((sql,letter) =>
  `replace(replace(${sql},'${letter}','${fold(letter)}'),'${letter.toUpperCase()}','${fold(letter)}')`,
  "lower(coalesce(municipality,'') || ' ' || coalesce(title,'') || ' ' || evidence_json || ' ' || kind_label)");

export async function searchPublicReports(env: Env,user: AuthUser,query: string,city: string|null) {
  const words=[...tokens(query)].slice(0,12);
  if (!words.length) return {items:[],partial:false};
  const now=Date.now();
  const territory=city ? ` AND m.municipality_code=? AND EXISTS (SELECT 1 FROM atlas_service_grants g
    WHERE g.tenant_id=m.tenant_id AND g.actor_id=u.id AND g.municipality_code=m.municipality_code
    AND g.valid_from_ms<=? AND g.expires_at_ms>? AND g.history_from_ms<=unixepoch(coalesce(m.published_at,m.captured_at))*1000)` : "";
  const sql=`WITH eligible AS (SELECT ${reportFields} ${reportFrom} ${territory} AND length(m.classification_evidence_json)>2)
    SELECT * FROM (SELECT eligible.*, ${searchable} AS search_text FROM eligible) WHERE ${words.map(()=>"instr(search_text,?)>0").join(" OR ")}
    ORDER BY observed_at DESC,id LIMIT 65`;
  const rows=await env.DB.prepare(sql)
    .bind(user.id,user.tenantId,...(city?[city,now,now]:[]),...words).all<PublicReportRow>();
  const ranked=await Promise.all(rows.results.slice(0,64).map(async row=>{
    const evidence=await reportFromRow(row,user.tenantId);
    if (!evidence) return null;
    const terms=tokens([row.municipality,row.kind_label,evidence.title,evidence.text].join(" "));
    const score=words.filter(word=>terms.has(word)).length;
    return score ? {score,item:{mentionId:row.id,title:evidence.title,text:evidence.text,url:evidence.url,
      source:row.source_name,municipality:row.municipality,observedAt:row.observed_at,version:evidence.version}} : null;
  }));
  const hits=ranked.filter(hit=>hit!==null).sort((a,b)=>b.score-a.score);
  return {items:hits.slice(0,8).map(hit=>hit.item),partial:rows.results.length>64 || hits.length>8};
}

export async function analysisEvidenceForMention(env: Env, user: AuthUser, mentionId: string) {
  const [approved, report] = await Promise.all([
    evidenceForMention(env, user, mentionId), publicReportForMention(env, user, mentionId),
  ]);
  return report ? [...approved, report] : approved;
}

export class OperationalRetrieval {
  constructor(private readonly env: Env, private readonly user: AuthUser, private readonly mentionId: string) {}
  async search(context: Context, query: string): Promise<Evidence[]> {
    if (context.tenantId !== this.user.tenantId || context.actorId !== this.user.id) {
      throw new HttpError(403, "Escopo de acesso inválido.", "ai_core_scope");
    }
    const allowed = await analysisEvidenceForMention(this.env, this.user, this.mentionId);
    const operational = rankAuthorized(context, query, allowed.filter(item => item.kind === "approved_fact"));
    // The selected report is already scoped by the mention, even when the topic uses synonyms.
    return [...allowed.filter(item => item.kind === "public_report"), ...operational];
  }
}
