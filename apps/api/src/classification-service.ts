import {
  applyClassificationPolicy,
  CLASSIFICATION_POLICY_VERSION,
  normalizeComparable,
} from "./classification-policy";
import { TEXT_MODEL } from "./ai-core/config";
import { municipalityKey, resolveMunicipality } from "./geography";
import { classifyComplaint } from "./openai";
import { resolveAIEnv } from "./ai-settings";
import { HttpError } from "./http";
import type { ComplaintClassification, Env, PressureStats } from "./types";

interface MentionRow {
  id: string;
  tenant_id: string;
  title: string | null;
  content: string;
  municipality: string | null;
  territory: string | null;
}

interface PressureRow {
  category_code: string;
  municipality_key: string;
  mentions_1h: number | null;
  mentions_2h: number | null;
  mentions_6h: number | null;
  unique_authors_1h: number | null;
  unique_authors_2h: number | null;
  unique_authors_6h: number | null;
  sources_6h: number | null;
  historic_mentions: number | null;
}

export async function createSafetyIdentifier(tenantId: string, actorId: string | null): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${tenantId}:${actorId ?? "automation"}`),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function asNumber(value: number | null | undefined): number {
  return Number(value ?? 0);
}

export async function groupedPressureStats(
  env: Env,
  tenantId: string,
  categoryCode: string | null = null,
  locationKey: string | null = null,
): Promise<Array<PressureStats & { categoryCode: string; locationKey: string }>> {
  const rows = await env.DB.prepare(
    `WITH events AS (
       SELECT category_code, municipality_key, datetime(published_at) AS event_at, source_id,
              channel || ':' || lower(NULLIF(trim(author_handle), '')) AS author_key
       FROM mentions
     WHERE tenant_id = ? AND (? IS NULL OR category_code = ?) AND (? IS NULL OR municipality_key = ?)
       AND municipality_key IS NOT NULL AND municipality_key <> 'unknown'
       AND status <> 'dismissed' AND relevance_score >= 0.6 AND classification_kind = 'complaint'
       AND datetime(published_at) <= datetime('now')
       AND datetime(published_at) >= datetime('now', '-30 days')
    ) SELECT category_code, municipality_key,
       SUM(CASE WHEN event_at >= datetime('now', '-1 hour') THEN 1 ELSE 0 END) AS mentions_1h,
       SUM(CASE WHEN event_at >= datetime('now', '-2 hours') THEN 1 ELSE 0 END) AS mentions_2h,
       SUM(CASE WHEN event_at >= datetime('now', '-6 hours') THEN 1 ELSE 0 END) AS mentions_6h,
       COUNT(DISTINCT CASE WHEN event_at >= datetime('now', '-1 hour') THEN author_key END) AS unique_authors_1h,
       COUNT(DISTINCT CASE WHEN event_at >= datetime('now', '-2 hours') THEN author_key END) AS unique_authors_2h,
       COUNT(DISTINCT CASE WHEN event_at >= datetime('now', '-6 hours') THEN author_key END) AS unique_authors_6h,
       COUNT(DISTINCT CASE WHEN event_at >= datetime('now', '-6 hours') THEN source_id END) AS sources_6h,
       SUM(CASE WHEN event_at >= datetime('now', '-30 days') AND event_at < datetime('now', '-1 day') THEN 1 ELSE 0 END) AS historic_mentions
     FROM events GROUP BY category_code, municipality_key`,
  ).bind(tenantId, categoryCode, categoryCode, locationKey, locationKey).all<PressureRow>();

  return rows.results.map((row) => ({
    categoryCode: row.category_code,
    locationKey: row.municipality_key,
    mentions1h: asNumber(row?.mentions_1h),
    mentions2h: asNumber(row?.mentions_2h),
    mentions6h: asNumber(row?.mentions_6h),
    uniqueAuthors1h: asNumber(row?.unique_authors_1h),
    uniqueAuthors2h: asNumber(row?.unique_authors_2h),
    uniqueAuthors6h: asNumber(row?.unique_authors_6h),
    sources6h: asNumber(row?.sources_6h),
    baselineDailyAverage: Number((asNumber(row?.historic_mentions) / 29).toFixed(2)),
  }));
}

export async function pressureStats(env: Env, tenantId: string, categoryCode: string, locationKey: string): Promise<PressureStats> {
  const [stats] = await groupedPressureStats(env, tenantId, categoryCode, locationKey);
  return stats ?? { mentions1h: 0, mentions2h: 0, mentions6h: 0, uniqueAuthors1h: 0, uniqueAuthors2h: 0, uniqueAuthors6h: 0, sources6h: 0, baselineDailyAverage: 0 };
}

async function linkCase(
  env: Env,
  tenantId: string,
  mentionId: string,
  classification: ReturnType<typeof applyClassificationPolicy>,
  geography: { code: string | null; key: string; municipality: string | null; territory: string | null },
): Promise<string | null> {
  if (!classification.relevant || !["complaint", "news"].includes(classification.kind)) {
    await env.DB.prepare(
      "UPDATE mentions SET status = 'dismissed' WHERE id = ? AND tenant_id = ?",
    ).bind(mentionId, tenantId).run();
    return null;
  }

  const candidateId = crypto.randomUUID();
  const slaDueAtInitial = new Date(Date.now() + classification.slaMinutes * 60_000).toISOString();
  const eligible = `tenant_id = ? AND category_code = ? AND municipality_key = ? AND municipality_key <> 'unknown'
    AND status IN ('open', 'monitoring', 'awaiting_information', 'responded') AND grouping_mode = 'automatic' AND merged_into IS NULL
    AND datetime(COALESCE(last_mention_at, created_at)) >= datetime('now', '-24 hours')`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO cases (id, tenant_id, title, summary, category, category_code, severity, confidence,
      municipality, municipality_code, municipality_key, territory, status, sla_due_at, classification_policy_version, last_mention_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, CURRENT_TIMESTAMP
      WHERE NOT EXISTS (SELECT 1 FROM cases WHERE ${eligible})
        AND NOT EXISTS (SELECT 1 FROM case_mentions cm JOIN cases c ON c.id = cm.case_id WHERE cm.mention_id = ? AND c.tenant_id = ?)`)
      .bind(candidateId, tenantId, `${classification.category} em ${geography.municipality ?? "local não identificado"}`,
        classification.summary, classification.category, classification.categoryCode, classification.severity, classification.confidence,
        geography.municipality, geography.code, geography.key, geography.territory, slaDueAtInitial, CLASSIFICATION_POLICY_VERSION,
        tenantId, classification.categoryCode, geography.key, mentionId, tenantId),
    env.DB.prepare(`INSERT OR IGNORE INTO case_mentions (case_id, mention_id)
      SELECT id, ? FROM cases WHERE tenant_id = ? AND (id = ? OR (${eligible}))
        AND NOT EXISTS (SELECT 1 FROM case_mentions WHERE mention_id = ?)
      ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, datetime(COALESCE(last_mention_at, created_at)) DESC, id LIMIT 1`)
      .bind(mentionId, tenantId, candidateId, tenantId, classification.categoryCode, geography.key, mentionId, candidateId),
  ]);
  const linked = await env.DB.prepare(`SELECT c.id FROM cases c JOIN case_mentions cm ON cm.case_id = c.id
    WHERE cm.mention_id = ? AND c.tenant_id = ? LIMIT 1`).bind(mentionId, tenantId).first<{ id: string }>();
  if (!linked) throw new Error("Não foi possível vincular a menção ao caso.");
  const caseId = linked.id;

  await env.DB.prepare(`UPDATE cases SET
    severity = COALESCE((SELECT MIN(m.severity) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id), severity),
    confidence = (SELECT AVG(m.confidence) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    mention_count = (SELECT COUNT(*) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    unique_author_count = (SELECT COUNT(DISTINCT m.channel || ':' || lower(NULLIF(trim(m.author_handle), ''))) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    source_count = (SELECT COUNT(DISTINCT m.source_id) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    last_mention_at = (SELECT MAX(datetime(m.captured_at)) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    pressure_level = ?, pressure_score = ?, velocity_6h = ?, baseline_ratio = ?, classification_policy_version = ?,
    sla_due_at = CASE WHEN sla_due_at IS NULL THEN datetime(created_at, ?)
      ELSE min(datetime(sla_due_at), datetime(created_at, ?)) END,
    version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`)
    .bind(classification.pressureLevel, classification.pressureScore, classification.velocity6h, classification.baselineRatio,
      CLASSIFICATION_POLICY_VERSION, `+${classification.slaMinutes} minutes`, `+${classification.slaMinutes} minutes`, caseId, tenantId).run();

  await env.DB.prepare(
    "UPDATE mentions SET status = 'linked' WHERE id = ? AND tenant_id = ?",
  ).bind(mentionId, tenantId).run();
  return caseId;
}

export async function persistClassification(
  env: Env,
  tenantId: string,
  mentionId: string,
  raw: ComplaintClassification,
  finalize = true,
) {
  const mention = await env.DB.prepare(
    `SELECT id, tenant_id, title, content, municipality, territory, human_reviewed_by
     FROM mentions WHERE id = ? AND tenant_id = ?`,
  ).bind(mentionId, tenantId).first<MentionRow & { human_reviewed_by: string | null }>();
  if (!mention) throw new Error("Menção não encontrada para classificação");
  if (mention.human_reviewed_by) throw new HttpError(409, 'Classificação revisada por uma pessoa. Use a revisão do caso.');

  const preliminaryCategory = applyClassificationPolicy(raw, {
    mentions1h: 0,
    mentions2h: 0,
    mentions6h: 0,
    uniqueAuthors1h: 0,
    uniqueAuthors2h: 0,
    uniqueAuthors6h: 0,
    sources6h: 0,
    baselineDailyAverage: 0,
  });
  const municipalityCandidate = raw.municipality ?? mention.municipality;
  const reference = await resolveMunicipality(env, municipalityCandidate);
  const geography = {
    code: reference?.ibgeCode ?? null,
    key: municipalityKey(reference, municipalityCandidate),
    municipality: reference?.name ?? municipalityCandidate?.trim() ?? null,
    territory: reference?.territory ?? raw.territory ?? mention.territory,
  };

  await env.DB.prepare(
    `UPDATE mentions SET category = ?, category_code = ?, municipality = ?, municipality_code = ?,
       municipality_key = ?, territory = ?, classification_kind = ?, sentiment = ?,
       relevance_score = ?, severity = ?, confidence = ?
     WHERE id = ? AND tenant_id = ?`,
  ).bind(
    preliminaryCategory.category,
    preliminaryCategory.categoryCode,
    geography.municipality,
    geography.code,
    geography.key,
    geography.territory,
    raw.kind,
    raw.sentiment,
    raw.relevant ? raw.confidence : 0,
    raw.severity,
    raw.confidence,
    mentionId,
    tenantId,
  ).run();

  const stats = await pressureStats(env, tenantId, preliminaryCategory.categoryCode, geography.key);
  const classification = applyClassificationPolicy(raw, stats);
  await env.DB.prepare(
    `UPDATE mentions SET category = ?, category_code = ?, severity = ?, classification_status = ?,
       classification_policy_version = ?, classification_evidence_json = ?, risk_flags_json = ?,
       classified_at = CURRENT_TIMESTAMP, classification_error = NULL
     WHERE id = ? AND tenant_id = ?`,
  ).bind(
    classification.category,
    classification.categoryCode,
    classification.severity,
    finalize ? "completed" : "processing",
    classification.policyVersion,
    JSON.stringify(classification.evidence),
    JSON.stringify(classification.riskFlags),
    mentionId,
    tenantId,
  ).run();
  const caseId = await linkCase(env, tenantId, mentionId, classification, geography);
  return { ...classification, caseId, municipality: geography.municipality, territory: geography.territory };
}

export async function classifyStoredMention(
  env: Env,
  tenantId: string,
  mentionId: string,
  actorId: string | null,
) {
  const mention = await env.DB.prepare(
    "SELECT id, title, content, classification_status, status, human_reviewed_by FROM mentions WHERE id = ? AND tenant_id = ?",
  ).bind(mentionId, tenantId).first<{ id: string; title: string | null; content: string; classification_status: string; status: string; human_reviewed_by: string | null }>();
  if (!mention) throw new Error("Menção não encontrada para classificação");
  if (mention.human_reviewed_by) throw new HttpError(409, 'Classificação revisada por uma pessoa. Use a revisão do caso.');
  if (mention.status === 'dismissed') throw new HttpError(409, 'Menção descartada pelo filtro de monitoramento.');
  if (mention.classification_status === 'completed') {
    const previous = await env.DB.prepare(`SELECT id, output_json FROM ai_runs WHERE tenant_id = ? AND input_reference = ?
      AND task = 'classify_mention' AND status = 'completed' ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .bind(tenantId, mentionId).first<{ id: string; output_json: string }>();
    if (previous) {
      const linked = await env.DB.prepare(`SELECT c.id FROM cases c JOIN case_mentions cm ON cm.case_id = c.id
        WHERE cm.mention_id = ? AND c.tenant_id = ? LIMIT 1`).bind(mentionId, tenantId).first<{ id: string }>();
      return { ...JSON.parse(previous.output_json) as Awaited<ReturnType<typeof persistClassification>>, caseId: linked?.id ?? null, aiRunId: previous.id };
    }
  }
  const claimToken = crypto.randomUUID();
  const claimed = await env.DB.prepare(
    `UPDATE mentions SET classification_status = 'processing', classification_error = NULL,
       classification_token = ?, classification_lease_until = datetime('now', '+10 minutes')
     WHERE id = ? AND tenant_id = ? AND human_reviewed_by IS NULL AND (classification_status <> 'processing' OR classification_lease_until IS NULL OR datetime(classification_lease_until) < CURRENT_TIMESTAMP)
     RETURNING id`,
  ).bind(claimToken, mentionId, tenantId).first();
  if (!claimed) throw new HttpError(409, "A menção já está em processamento. Aguarde a conclusão.", "classification_busy");

  const started = Date.now();
  const runId = crypto.randomUUID();
  try {
    const result = await classifyComplaint(
      await resolveAIEnv(env, tenantId),
      await createSafetyIdentifier(tenantId, actorId),
      `${mention.title ?? ""}\n${mention.content}`,
    );
    const stillOwner = await env.DB.prepare("SELECT id FROM mentions WHERE id = ? AND tenant_id = ? AND classification_token = ?")
      .bind(mentionId, tenantId, claimToken).first();
    if (!stillOwner) throw new HttpError(409, "A classificação foi assumida por outro processamento.", "classification_lease_lost");
    const classification = await persistClassification(env, tenantId, mentionId, result.data, false);
    await env.DB.batch([env.DB.prepare(
      `INSERT INTO ai_runs
       (id, tenant_id, user_id, task, model, prompt_version, input_reference, output_json,
        status, input_tokens, output_tokens, latency_ms)
       VALUES (?, ?, ?, 'classify_mention', ?, ?, ?, ?, 'completed', ?, ?, ?)`,
    ).bind(
      runId,
      tenantId,
      actorId,
      result.model,
      CLASSIFICATION_POLICY_VERSION,
      mentionId,
      JSON.stringify(classification),
      result.usage?.input_tokens ?? null,
      result.usage?.output_tokens ?? null,
      Date.now() - started,
    ), env.DB.prepare("UPDATE mentions SET classification_status = 'completed', classification_lease_until = NULL WHERE id = ? AND tenant_id = ? AND classification_token = ?")
      .bind(mentionId, tenantId, claimToken)]);
    return { ...classification, aiRunId: runId };
  } catch (error) {
    const message = error instanceof HttpError && error.code === "ai_provider_error"
      ? "Falha de comunicação com o provedor de IA."
      : "Falha na classificação. Consulte os eventos de execução.";
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE mentions SET classification_status = 'failed', classification_error = ?
         WHERE id = ? AND tenant_id = ? AND classification_token = ?`,
      ).bind(message.slice(0, 500), mentionId, tenantId, claimToken),
      env.DB.prepare(
        `INSERT INTO ai_runs
         (id, tenant_id, user_id, task, model, prompt_version, input_reference, status, latency_ms, error_message)
         VALUES (?, ?, ?, 'classify_mention', ?, ?, ?, 'failed', ?, ?)`,
      ).bind(
        runId,
        tenantId,
        actorId,
        env.OPENAI_MODEL || TEXT_MODEL.id,
        CLASSIFICATION_POLICY_VERSION,
        mentionId,
        Date.now() - started,
        message.slice(0, 500),
      ),
    ]);
    throw error;
  }
}

export function normalizeAdHocClassification(classification: ComplaintClassification) {
  return applyClassificationPolicy(classification, {
    mentions1h: 0,
    mentions2h: 0,
    mentions6h: 0,
    uniqueAuthors1h: 0,
    uniqueAuthors2h: 0,
    uniqueAuthors6h: 0,
    sources6h: 0,
    baselineDailyAverage: 0,
  });
}

export function fallbackMunicipalityKey(value?: string | null): string {
  const normalized = value ? normalizeComparable(value) : "";
  return normalized ? `text:${normalized}` : "unknown";
}
