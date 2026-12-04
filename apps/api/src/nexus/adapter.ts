import { nexusSuggestions } from "../semantic/relations";
import { canonicalUrl, correlate, evidenceSummary, parseTime, type Signal } from "./engine";

interface Statement {
  bind(...values: (string | number)[]): Statement;
  all<T>(): Promise<{ results: T[] }>;
}
export interface Database { prepare(sql: string): Statement }
interface MentionRow {
  id: string;
  tenant_id: string;
  title: string | null;
  content: string | null;
  text_cut: number;
  captured_at: string;
  published_at: string | null;
  municipality_code: string | null;
  municipality: string | null;
  category_code: string | null;
  category: string | null;
  canonical_url: string | null;
  source_id: string | null;
  source_name: string | null;
  channel: string;
  source_state: string | null;
  last_collected_at: string | null;
  source_warning: number;
  case_id: string | null;
}

export const NEXUS_PERIODS = [1, 2, 7, 90] as const;

export const limits = { signals: 120, edges: 200, candidates: 800, maxHours: 48, text: 2500 } as const;

// First walk the tenant/captured index with a hard row cap. Date formats in published_at
// vary across collectors, so normalize only inside that bounded candidate set.
export const SAMPLE_SQL = `WITH scanned AS MATERIALIZED (
  SELECT id, published_at, classification_status, status, captured_at, rowid AS capture_order FROM mentions
  WHERE tenant_id = ? AND captured_at >= ?
  ORDER BY captured_at DESC, rowid ASC LIMIT 801
), selected AS MATERIALIZED (
  SELECT id FROM (SELECT * FROM scanned ORDER BY captured_at DESC, capture_order ASC LIMIT 800)
  WHERE classification_status = 'completed' AND status <> 'dismissed'
    AND julianday(published_at) >= julianday(?) AND julianday(published_at) < julianday(?)
  ORDER BY julianday(published_at) DESC, id LIMIT 121
)
SELECT m.id, m.tenant_id, substr(m.title, 1, 500) AS title,
  substr(m.content, 1, 2000) AS content,
  CASE WHEN length(m.title) > 500 OR length(m.content) > 2000 THEN 1 ELSE 0 END AS text_cut,
  m.captured_at, m.published_at, m.municipality_code, m.municipality, m.category_code, m.category, m.canonical_url,
  s.id AS source_id, s.name AS source_name, m.channel,
  s.status AS source_state, s.last_collected_at,
  CASE WHEN s.last_error IS NULL THEN 0 ELSE 1 END AS source_warning,
  (SELECT c.id FROM case_mentions cm JOIN cases c ON c.id = cm.case_id AND c.tenant_id = m.tenant_id
   WHERE cm.mention_id = m.id ORDER BY cm.case_id LIMIT 1) AS case_id
FROM selected q JOIN mentions m ON m.id = q.id AND m.tenant_id = ?
LEFT JOIN sources s ON s.id = m.source_id AND s.tenant_id = m.tenant_id AND s.deleted_at IS NULL
ORDER BY julianday(m.published_at) DESC, m.id`;

const SCAN_SQL = `SELECT COUNT(*) AS total FROM (
  SELECT 1 FROM mentions WHERE tenant_id = ? AND captured_at >= ?
  ORDER BY captured_at DESC LIMIT 801
)`;

function safeEvidenceUrl(value: string | null) {
  return value && canonicalUrl(value) ? value : null;
}

export async function inspectMentions(db: Database, tenantId: string, since: string, until: string, semantic = false) {
  const start = parseTime(since), end = parseTime(until);
  if (!tenantId || !Number.isFinite(start) || !Number.isFinite(end) || start >= end || end - start > Math.max(...NEXUS_PERIODS) * 86_400_000) {
    throw new Error("invalid scope");
  }
  const window = { since: new Date(start).toISOString(), until: new Date(end).toISOString() };
  const cutoff = new Date(start).toISOString().slice(0, 10);
  const [sample, scan] = await Promise.all([
    db.prepare(SAMPLE_SQL).bind(tenantId, cutoff, window.since, window.until, tenantId).all<MentionRow>(),
    db.prepare(SCAN_SQL).bind(tenantId, cutoff).all<{ total: number }>(),
  ]);
  if (sample.results.some(row => row.tenant_id !== tenantId)) throw new Error("tenant mismatch");
  const scanTruncated = Number(scan.results[0]?.total) > limits.candidates;
  const sampleTruncated = sample.results.length > limits.signals;
  const rows = sample.results.slice(0, limits.signals);
  const signals: Signal[] = rows.map(row => ({
    id: row.id, tenantId, title: row.title ?? "", text: row.content ?? "", publishedAt: row.published_at ?? "",
    municipalityCode: row.municipality_code, categoryCode: row.category_code, sourceId: row.source_id,
    url: row.canonical_url,
  }));
  const result = correlate(tenantId, signals, { maxHours: limits.maxHours, maxSignals: limits.signals, maxEdges: limits.edges });
  const semanticReview=semantic?nexusSuggestions(tenantId,signals):null;
  const used = new Set([...result.edges,...(semanticReview?.suggestions??[])].flatMap(edge => [edge.from, edge.to]));
  const textTruncated = rows.filter(row => row.text_cut).length;
  return {
    ...result,
    ...(semanticReview?{semanticReview:{...semanticReview,complete:semanticReview.complete && !scanTruncated && !sampleTruncated}}:{}),
    complete: result.complete && !scanTruncated && !sampleTruncated && !textTruncated,
    scanTruncated, sampleTruncated, textTruncated, window, limits,
    evidence: evidenceSummary(tenantId, signals),
    mentions: rows.filter(row => used.has(row.id)).map(row => ({
      id: row.id, title: row.title, publishedAt: row.published_at,
      municipality: row.municipality, municipalityCode: row.municipality_code,
      category: row.category, categoryCode: row.category_code,
      source: row.source_name, channel: row.channel, url: safeEvidenceUrl(row.canonical_url), caseId: row.case_id,
      sourceHealth: { state: row.source_state, lastCollectionAt: row.last_collected_at, warning: Boolean(row.source_warning) },
    })),
    municipalities: [...new Set(rows.flatMap(row => row.municipality_code && /^\d{7}$/u.test(row.municipality_code) ? [row.municipality_code] : []))]
      .map(code => ({ code, name: rows.find(row => row.municipality_code === code && row.municipality)?.municipality ?? code,
        sampledMentions: rows.filter(row => row.municipality_code === code).length })),
  };
}
