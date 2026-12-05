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
  content: string;
  evidence_json: string;
}

async function publicReportForMention(env: Env, user: AuthUser, mentionId: string) {
  // This completed outcome records the public-origin and monitoring-term checks.
  const row = await env.DB.prepare(`SELECT m.id, m.title, m.canonical_url, substr(m.content, 1, 2500) AS content,
    m.classification_evidence_json AS evidence_json
    FROM mentions m
    JOIN historical_recovery_items r ON r.mention_id=m.id AND r.tenant_id=m.tenant_id AND r.content_hash=m.content_hash
      AND r.state='completed' AND r.outcome='classified'
    JOIN sources s ON s.id=m.source_id AND s.tenant_id=m.tenant_id AND s.deleted_at IS NULL
    JOIN users u ON u.id=? AND u.tenant_id=m.tenant_id AND u.status='active'
      AND u.role IN ('platform_admin','tenant_admin','operator')
    WHERE m.id=? AND m.tenant_id=? AND m.status<>'dismissed' AND m.classification_status='completed'
      AND m.relevance_score>=0.6 AND m.classification_kind IN ('complaint','news','question','praise')
      AND m.canonical_url IS NOT NULL AND json_valid(m.classification_evidence_json)
    LIMIT 1`).bind(user.id, mentionId, user.tenantId).first<PublicReportRow>();
  if (!row) return null;

  const url = URL.canParse(row.canonical_url) ? new URL(row.canonical_url) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return null;
  const quotes: unknown = JSON.parse(row.evidence_json);
  if (!Array.isArray(quotes)) return null;
  const source = [row.title ?? "", row.content].join("\n").toLocaleLowerCase("pt-BR");
  const text = [...new Set(quotes.flatMap((value: unknown) => {
    if (typeof value !== "string") return [];
    const quote = value.trim().replace(/^["“”]+|["“”]+$/gu, "").trim();
    return quote.length >= 12 && quote.length <= 260 && source.includes(quote.toLocaleLowerCase("pt-BR"))
      ? [minimizePublicMessage(quote).replace(/(?<!\w)@[\w.]{2,30}/gu, "[perfil omitido]")] : [];
  }))].filter(Boolean).slice(0, 2).join("\n");
  if (!text) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([url.href, row.title, text])));
  const version = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  return { id: "report-" + row.id, version, kind: "public_report" as const, tenantId: user.tenantId, text,
    title: row.title ?? "Publicação monitorada", url: url.href, validUntil: null };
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
