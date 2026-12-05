import { processingStage, recoveryJoin } from "./mention-processing";
import { officialDevelopmentTerritory } from "./atlas/catalog";
import { dashboardFilters, dashboardLabel, type DashboardFilters } from "./dashboard-filters";
import type { Env } from "./types";
import { groupedPressureStats } from "./classification-service";
import { calculatePressure, normalizeComparable } from "./classification-policy";

function safeDays(value: string | null): number {
  const parsed = Number(value ?? "30");
  return [7, 30, 90, 180, 365].includes(parsed) ? parsed : 30;
}

export async function getDashboardSummary(env: Env, tenantId: string, daysValue: string | null, filtersInput: DashboardFilters = {}) {
  const days = safeDays(daysValue);
  const asOf = new Date();
  const since = new Date(asOf.getTime() - days * 86_400_000).toISOString();

  // Keep the exact datetime comparison while letting SQLite seek the capture index.
  // The lexical margin includes timestamps carrying explicit UTC offsets.
  const capturedFloor = new Date(Date.parse(since) - 86_400_000).toISOString().slice(0, 10);
  const scope = dashboardFilters(filtersInput);
  const caseValues = scope.values.length ? [since, ...scope.values] : [];
  const cityLabel = dashboardLabel("m.municipality", "Não identificado");
  const stateScope = `m.municipality_code IS NULL AND ${cityLabel} = 'Não identificado' AND lower(trim(m.territory)) = 'piauí'`;
  const [totals, channels, categories, severities, territories, timeline, pressureClusters, municipalityPressure,
    caseMetrics, currentGroups, options, coverage] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS mentions,
         SUM(CASE WHEN relevance_score >= 0.6 AND classification_kind = 'complaint' THEN 1 ELSE 0 END) AS relevant_mentions,
         SUM(CASE WHEN severity IN ('P1', 'P2') THEN 1 ELSE 0 END) AS high_risk_mentions,
         SUM(CASE WHEN ${processingStage} IN ('pending','failed') THEN 1 ELSE 0 END) AS pending_classifications,
         MAX(captured_at) AS last_captured_at
       FROM mentions m ${recoveryJoin} WHERE m.tenant_id = ? AND status <> 'dismissed' AND captured_at >= ? AND datetime(captured_at) >= datetime(?)${scope.sql}`,
    )
      .bind(tenantId, capturedFloor, since, ...scope.values)
      .first<{ mentions: number; relevant_mentions: number; high_risk_mentions: number; pending_classifications: number; last_captured_at: string | null }>(),
    env.DB.prepare(
      `SELECT channel AS label, COUNT(*) AS value FROM mentions
       WHERE tenant_id = ? AND status <> 'dismissed' AND captured_at >= ? AND datetime(captured_at) >= datetime(?)${scope.sql} GROUP BY channel ORDER BY value DESC`,
    )
      .bind(tenantId, capturedFloor, since, ...scope.values)
      .all<{ label: string; value: number }>(),
    env.DB.prepare(
      `SELECT ${dashboardLabel('category', 'Não classificado')} AS label, COUNT(*) AS value FROM mentions
       WHERE tenant_id = ? AND status <> 'dismissed' AND captured_at >= ? AND datetime(captured_at) >= datetime(?)${scope.sql} GROUP BY label ORDER BY value DESC`,
    )
      .bind(tenantId, capturedFloor, since, ...scope.values)
      .all<{ label: string; value: number }>(),
    env.DB.prepare(
      `SELECT severity AS label, COUNT(*) AS value FROM cases
       WHERE tenant_id = ? AND status <> 'dismissed' AND merged_into IS NULL AND datetime(created_at) >= datetime(?)${scope.caseSql} GROUP BY severity ORDER BY severity`,
    )
      .bind(tenantId, since, ...caseValues)
      .all<{ label: string; value: number }>(),
    env.DB.prepare(
      `SELECT ${dashboardLabel('territory', 'Não identificado')} AS label, COUNT(*) AS value FROM mentions
       WHERE tenant_id = ? AND status <> 'dismissed' AND captured_at >= ? AND datetime(captured_at) >= datetime(?)${scope.sql} GROUP BY label ORDER BY value DESC`,
    )
      .bind(tenantId, capturedFloor, since, ...scope.values)
      .all<{ label: string; value: number }>(),
    env.DB.prepare(
      `SELECT date(captured_at, '-3 hours') AS date, COUNT(*) AS mentions,
              SUM(CASE WHEN severity IN ('P1', 'P2') THEN 1 ELSE 0 END) AS critical
       FROM mentions WHERE tenant_id = ? AND status <> 'dismissed' AND captured_at >= ? AND datetime(captured_at) >= datetime(?)${scope.sql}
       GROUP BY date(captured_at, '-3 hours') ORDER BY date(captured_at, '-3 hours')`,
    )
      .bind(tenantId, capturedFloor, since, ...scope.values)
      .all<{ date: string; mentions: number; critical: number }>(),
    env.DB.prepare(
      `SELECT id, title, category, category_code, municipality_key, severity, municipality, territory, pressure_level,
              pressure_score, mention_count, unique_author_count, source_count,
              velocity_6h, baseline_ratio, last_mention_at, status
       FROM cases
       WHERE tenant_id = ? AND status NOT IN ('resolved', 'dismissed')
         AND merged_into IS NULL AND datetime(COALESCE(last_mention_at, created_at)) >= datetime(?)${scope.caseSql}
       ORDER BY CASE pressure_level WHEN 'crisis' THEN 4 WHEN 'alert' THEN 3
                    WHEN 'watch' THEN 2 ELSE 1 END DESC,
                pressure_score DESC, last_mention_at DESC`,
    ).bind(tenantId, since, ...caseValues).all(),
    env.DB.prepare(
      `SELECT CASE WHEN ${stateScope} THEN 'Piauí (abrangência estadual)' ELSE COALESCE(mu.name, ${cityLabel}) END AS label,
              mu.ibge_code,
              CASE WHEN mu.ibge_code IS NOT NULL THEN 'municipal' WHEN ${stateScope} THEN 'statewide' ELSE 'unresolved' END AS geographic_scope,
              COUNT(*) AS mentions,
              SUM(CASE WHEN m.relevance_score >= 0.6 AND m.classification_kind = 'complaint' THEN 1 ELSE 0 END) AS complaints,
              SUM(CASE WHEN m.severity IN ('P1', 'P2') THEN 1 ELSE 0 END) AS high_risk,
              SUM(CASE WHEN ${processingStage} IN ('pending','failed') THEN 1 ELSE 0 END) AS pending_classifications,
              mu.active_connections
       FROM mentions m
       ${recoveryJoin} LEFT JOIN municipalities mu ON mu.ibge_code = m.municipality_code
       WHERE m.tenant_id = ? AND m.status <> 'dismissed' AND m.captured_at >= ? AND julianday(m.captured_at) >= julianday(?) AND julianday(m.captured_at) < julianday(?)${scope.aliasSql}
       GROUP BY mu.ibge_code, label, geographic_scope
       ORDER BY complaints DESC`,
    ).bind(tenantId, capturedFloor, since, asOf.toISOString(), ...scope.values).all<{
      label: string;
      ibge_code: string | null;
      geographic_scope: "municipal" | "statewide" | "unresolved";
      mentions: number;
      complaints: number;
      high_risk: number;
      active_connections: number | null;
      pending_classifications: number;
    }>(),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status NOT IN ('resolved', 'dismissed') AND severity IN ('P1', 'P2') THEN 1 ELSE 0 END) AS critical_open,
         AVG(CASE WHEN first_response_at IS NOT NULL THEN
           (julianday(first_response_at) - julianday(created_at)) * 86400 END) AS avg_response_seconds,
         AVG(CASE WHEN first_response_at IS NOT NULL AND sla_due_at IS NOT NULL THEN
           CASE WHEN datetime(first_response_at) <= datetime(sla_due_at) THEN 1.0 ELSE 0.0 END END) * 100 AS sla_percentage
       FROM cases WHERE tenant_id = ? AND status <> 'dismissed' AND merged_into IS NULL AND datetime(created_at) >= datetime(?)${scope.caseSql}`,
    )
      .bind(tenantId, since, ...caseValues)
      .first<{ critical_open: number; avg_response_seconds: number | null; sla_percentage: number | null }>(),
    groupedPressureStats(env, tenantId),
    env.DB.prepare(`SELECT DISTINCT channel, ${dashboardLabel('territory', 'Não identificado')} AS territory,
      ${dashboardLabel('category', 'Não classificado')} AS category FROM mentions
      WHERE tenant_id = ? AND status <> 'dismissed' AND captured_at >= ? AND datetime(captured_at) >= datetime(?)`)
      .bind(tenantId, capturedFloor, since).all<{channel:string;territory:string;category:string}>(),
    env.DB.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN last_error IS NOT NULL AND last_error <> '' THEN 1 ELSE 0 END) AS errors,
      MAX(last_collected_at) AS last_collection FROM sources WHERE tenant_id = ? AND deleted_at IS NULL`)
      .bind(tenantId).first<{total:number;active:number;errors:number;last_collection:string|null}>(),
  ]);

  const rank = { normal: 0, watch: 1, alert: 2, crisis: 3 };
  const currentPressure = new Map<string, ReturnType<typeof calculatePressure>>();
  const pressureByLocation = new Map<string, ReturnType<typeof calculatePressure>>();
  for (const group of currentGroups) {
    const pressure = calculatePressure(group);
    currentPressure.set(JSON.stringify([group.categoryCode, group.locationKey]), pressure);
    const previous = pressureByLocation.get(group.locationKey);
    if (!previous || rank[pressure.level] > rank[previous.level] ||
      (pressure.level === previous.level && pressure.score > previous.score)) {
      pressureByLocation.set(group.locationKey, pressure);
    }
  }
  const liveClusters = pressureClusters.results.map((cluster) => {
    const pressure = currentPressure.get(JSON.stringify([cluster.category_code, cluster.municipality_key]));
    return { ...cluster, pressure_observed: pressure !== undefined, municipality_key: cluster.municipality_key, pressure_level: pressure?.level ?? "normal", pressure_score: pressure?.score ?? 0,
      velocity_6h: pressure?.velocity6h ?? 0, baseline_ratio: pressure?.baselineRatio ?? 0 };
  }).sort((a, b) => rank[b.pressure_level] - rank[a.pressure_level] || b.pressure_score - a.pressure_score);
  const unique = (key: 'channel'|'territory'|'category') => [...new Set(options.results.map(row => row[key]))].sort((a,b) => a.localeCompare(b, 'pt-BR'));
  return {
    filters: scope.filters,
    filterOptions: { channels: unique('channel'), territories: unique('territory'), categories: unique('category') },
    quality: { pendingClassifications: Number(totals?.pending_classifications ?? 0), lastCapturedAt: totals?.last_captured_at ?? null },
    coverage: { total: Number(coverage?.total ?? 0), active: Number(coverage?.active ?? 0), errors: Number(coverage?.errors ?? 0), lastCollection: coverage?.last_collection ?? null },
    since,
    periodDays: days,
    generatedAt: asOf.toISOString(),
    kpis: {
      mentions: Number(totals?.mentions ?? 0),
      relevantMentions: Number(totals?.relevant_mentions ?? 0),
      highRiskMentions: Number(totals?.high_risk_mentions ?? 0),
      criticalOpen: Number(caseMetrics?.critical_open ?? 0),
      averageResponseMinutes: caseMetrics?.avg_response_seconds == null ? null : Math.round(Number(caseMetrics.avg_response_seconds) / 60),
      slaPercentage: caseMetrics?.sla_percentage == null ? null : Math.round(Number(caseMetrics.sla_percentage)),
      activeClusters: liveClusters.length,
      pressureAlerts: liveClusters.filter((cluster) => ["alert", "crisis"].includes(cluster.pressure_level)).length,
    },
    channels: channels.results,
    categories: categories.results,
    severities: severities.results,
    territories: territories.results,
    timeline: timeline.results,
    pressureClusters: liveClusters.slice(0, 8),
    municipalities: municipalityPressure.results.map((item) => {
      const pressure = item.ibge_code ? pressureByLocation.get(`ibge:${item.ibge_code}`) : undefined;
      return {
        label: item.label,
        ibgeCode: item.ibge_code,
        mentions: Number(item.mentions ?? 0),
        complaints: Number(item.complaints ?? 0),
        highRisk: Number(item.high_risk ?? 0),
        activeConnections: item.active_connections == null ? null : Number(item.active_connections),
        complaintsPer10kConnections: item.active_connections
          ? Number(((Number(item.complaints ?? 0) * 10_000) / Number(item.active_connections)).toFixed(2))
          : null,
        pressureScore: pressure?.score ?? 0,
        pressureLevel: pressure?.level ?? "normal",
        hasPressureSignal: pressure !== undefined,
        geographicScope: item.geographic_scope,
        pendingClassifications: item.pending_classifications,
      };
    }).sort((a, b) => b.pressureScore - a.pressureScore || b.complaints - a.complaints),
  };
}

export async function listMentions(env: Env, tenantId: string, limitValue: string | null, view: "intelligence" | "triage" | null = null) {
  const requested = Number(limitValue ?? "50");
  const limit = Number.isSafeInteger(requested) ? Math.min(Math.max(requested, 1), 100) : 50;
  const result = await env.DB.prepare(
    `WITH runs AS (
       SELECT input_reference, task, output_json,
              ROW_NUMBER() OVER (PARTITION BY input_reference, task ORDER BY created_at DESC, rowid DESC) AS sequence
       FROM ai_runs
       WHERE tenant_id = ?1 AND status = 'completed' AND json_valid(output_json)
         AND task IN ('classify_mention', 'classify_radar', 'classify_historical')
     ), candidates AS (
       SELECT m.id, m.title, CASE WHEN ?2 IS NULL THEN m.content END AS content,
              m.channel, m.author_name, m.author_handle, m.published_at, m.captured_at,
              m.municipality, m.territory, m.category, m.sentiment, m.severity, m.confidence, m.status, m.canonical_url,
              m.category_code, m.municipality_code, m.municipality_key, m.classification_kind,
              m.classification_status, m.classification_policy_version,
              CASE WHEN ?2 IS NULL THEN m.classification_evidence_json END AS classification_evidence_json,
              m.risk_flags_json, m.classification_error,
              ${processingStage} AS processing_stage,
              CASE WHEN m.classification_status <> 'completed' AND recovery.state IN ('review','ineligible')
                THEN recovery.outcome END AS classification_review_reason,
              CASE WHEN m.classification_status <> 'completed' AND recovery.state = 'review'
                AND recovery.outcome = 'human_review_required'
                THEN json_extract(metered.output_json, '$.category') END AS classification_suggested_category,
              s.name AS source_name, c.id AS case_id, c.pressure_level, c.pressure_score,
              c.mention_count AS case_mention_count, c.unique_author_count, c.source_count,
              c.velocity_6h, c.baseline_ratio,
              COALESCE(standard.output_json, metered.output_json) AS analysis,
              COALESCE(m.title, '') || char(10) || m.content AS source_text
       FROM mentions m
       LEFT JOIN sources s ON s.id = m.source_id AND s.tenant_id = m.tenant_id
       ${recoveryJoin}
       LEFT JOIN runs standard ON standard.input_reference = m.id AND standard.task = 'classify_mention'
         AND standard.sequence = 1 AND m.classification_status = 'completed'
       LEFT JOIN runs metered ON metered.input_reference = m.id
         AND metered.task = CASE recovery.source_mode WHEN 'radar' THEN 'classify_radar' ELSE 'classify_historical' END
         AND metered.sequence = 1
         AND ((recovery.state = 'completed' AND recovery.outcome = 'classified' AND m.classification_status = 'completed')
           OR (recovery.state = 'review' AND recovery.outcome = 'human_review_required'))
       LEFT JOIN cases c ON c.tenant_id = m.tenant_id AND c.id = (
         SELECT cm.case_id FROM case_mentions cm JOIN cases own ON own.id = cm.case_id AND own.tenant_id = m.tenant_id
         WHERE cm.mention_id = m.id ORDER BY cm.created_at DESC, cm.case_id LIMIT 1
       )
       WHERE m.tenant_id = ?1 AND m.status <> 'dismissed'
         AND (?2 IS NULL OR (json_extract(analysis, '$.relevant') IS NOT 0
           AND json_extract(analysis, '$.kind') IS NOT 'irrelevant'))
     ), grounded AS (
       SELECT candidates.*,
              CASE WHEN json_extract(analysis, '$.relevant') = 1
                     AND json_extract(analysis, '$.kind') <> 'irrelevant'
                     AND json_type(analysis, '$.summary') = 'text'
                     AND length(trim(json_extract(analysis, '$.summary'))) BETWEEN 1 AND 480
                THEN trim(json_extract(analysis, '$.summary')) END AS briefing,
              json_extract(analysis, '$.territory') AS reported_territory,
              (SELECT json_group_array(quote) FROM (
                SELECT DISTINCT trim(e.value, ' "“”' || char(9) || char(10) || char(13)) AS quote
                FROM json_each(candidates.analysis, '$.evidence') e
                WHERE e.type = 'text' AND length(quote) BETWEEN 12 AND 260
                  AND instr(lower(candidates.source_text), lower(quote)) > 0
                LIMIT 2
              )) AS source_quotes
       FROM candidates
     )
     SELECT * FROM grounded
     WHERE ?2 IS NULL OR (?2 = 'intelligence' AND briefing IS NOT NULL AND source_quotes <> '[]')
       OR (?2 = 'triage' AND (briefing IS NULL OR source_quotes = '[]'))
     ORDER BY captured_at DESC, id DESC LIMIT ?3`,
  )
    .bind(tenantId, view, limit)
    .all<{
      id: string;
      content: string | null;
      category_code: string | null;
      municipality_key: string | null;
      municipality_code: string | null;
      analysis: string | null;
      source_text: string;
      briefing: string | null;
      source_quotes: string;
      reported_territory: unknown;
      [column: string]: unknown;
    }>();
  const groups = await groupedPressureStats(env, tenantId);
  const pressures = new Map(groups.map((group) => [JSON.stringify([group.categoryCode, group.locationKey]), calculatePressure(group)]));
  return result.results.map(({briefing, source_quotes, analysis, source_text, reported_territory, ...mention}) => {
    const pressure = pressures.get(JSON.stringify([mention.category_code, mention.municipality_key]));
    const state = typeof reported_territory === 'string'
      && /^(piaui|pi|estado do piaui)$/u.test(normalizeComparable(reported_territory))
      && /\bpiaui\b/u.test(normalizeComparable(source_text.slice(0, 4_000))) ? 'Piauí' : null;
    return { ...mention, development_territory: officialDevelopmentTerritory(mention.municipality_code),
      classification_analysis: briefing && source_quotes !== '[]' ? {
      summary: briefing, evidence: JSON.parse(source_quotes) as string[], state,
    } : null, pressure_level: pressure?.level ?? "normal", pressure_score: pressure?.score ?? 0,
      velocity_6h: pressure?.velocity6h ?? 0, baseline_ratio: pressure?.baselineRatio ?? 0 };
  });
}

export async function listSources(env: Env, tenantId: string) {
  const result = await env.DB.prepare(
    `WITH ig_usage AS (
       SELECT source_id, sum(coalesce(json_extract(metadata_json,'$.extracted'),0)) AS reads7
       FROM collection_usage WHERE tenant_id=?1 AND provider='scrapfly' AND request_count=0
       AND created_at>=datetime('now','-7 days') GROUP BY source_id
     ), ig_mentions AS (
       SELECT source_id,count(*) AS mentions7,count(*) FILTER(WHERE classification_status='completed') AS classified7
       FROM mentions WHERE tenant_id=?1 AND channel='instagram' AND status<>'dismissed'
       AND julianday(captured_at)>=julianday('now','-7 days') GROUP BY source_id
     )
     SELECT id, type, provider, name, base_url, municipality, territory, scope, priority,
              CASE WHEN type='instagram' THEN (SELECT count(*) FROM instagram_backlog b
                WHERE b.tenant_id=sources.tenant_id AND b.source_id=sources.id) END AS ig_links,
              coalesce(u.reads7,0) AS ig_reads7,coalesce(im.mentions7,0) AS ig_mentions7,
              coalesce(im.classified7,0) AS ig_classified7,
              schedule, status, last_collected_at, last_error, created_at, json_extract(config_json, '$.mode') AS collector_mode,
              CASE WHEN json_extract(config_json, '$.catalog.origin')='owner-piaui-instagram-csv'
                THEN json_extract(config_json, '$.catalog.evidence') END AS catalog_evidence,
              ((SELECT COUNT(*) FROM instagram_backlog b WHERE b.tenant_id = sources.tenant_id AND b.source_id = sources.id AND b.state IN ('pending','ready')) + (SELECT COUNT(*) FROM web_backlog b WHERE b.tenant_id = sources.tenant_id AND b.source_id = sources.id AND b.state IN ('pending','ready'))) AS pending_posts,
              ((SELECT COUNT(*) FROM instagram_backlog b WHERE b.tenant_id = sources.tenant_id AND b.source_id = sources.id AND b.state = 'failed') + (SELECT COUNT(*) FROM web_backlog b WHERE b.tenant_id = sources.tenant_id AND b.source_id = sources.id AND b.state = 'failed')) AS failed_posts
     FROM sources LEFT JOIN ig_usage u ON u.source_id=sources.id LEFT JOIN ig_mentions im ON im.source_id=sources.id
     WHERE tenant_id = ?1 AND deleted_at IS NULL ORDER BY priority, name`,
  )
    .bind(tenantId)
    .all();
  return result.results;
}

export async function listMonitoringTerms(env: Env, tenantId: string) {
  const result = await env.DB.prepare(
    `SELECT id, term, action, match_type, channels_json, municipality, territory,
            priority, status, created_at, updated_at
     FROM monitoring_terms WHERE tenant_id = ?
     ORDER BY status, action, priority, term COLLATE NOCASE`,
  )
    .bind(tenantId)
    .all();
  return result.results;
}

export async function getCollectionUsageSummary(env: Env, tenantId: string, daysValue: string | null) {
  const days = safeDays(daysValue);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const providers = await env.DB.prepare(
    `SELECT provider, SUM(request_count) AS request_count,
            SUM(provider_credits) AS provider_credits,
            SUM(items_found) AS items_found, SUM(items_created) AS items_created
     FROM collection_usage WHERE tenant_id = ? AND datetime(created_at) >= datetime(?)
     GROUP BY provider ORDER BY request_count DESC`,
  ).bind(tenantId, since).all<{
    provider: string;
    request_count: number;
    provider_credits: number;
    items_found: number;
    items_created: number;
  }>();
  const openai = await env.DB.prepare(`SELECT COALESCE(SUM(request_count),0) AS requests,
    COALESCE(SUM(json_extract(metadata_json,'$.inputTokens')),0) AS inputTokens,
    COALESCE(SUM(json_extract(metadata_json,'$.outputTokens')),0) AS outputTokens,
    COALESCE(SUM(json_extract(metadata_json,'$.toolCalls')),0) AS toolCalls,
    COALESCE(SUM(CASE WHEN json_extract(metadata_json,'$.inputTokens') IS NULL THEN 1 ELSE 0 END),0) AS unknownUsage
    FROM collection_usage WHERE tenant_id = ? AND provider = 'openai' AND request_count > 0 AND datetime(created_at) >= datetime(?)`)
    .bind(tenantId, since).first();
  return {
    days,
    openai,
    providers: providers.results,
    totals: providers.results.reduce((total, provider) => ({
      requestCount: total.requestCount + Number(provider.request_count ?? 0),
      providerCredits: total.providerCredits + Number(provider.provider_credits ?? 0),
      itemsFound: total.itemsFound + Number(provider.items_found ?? 0),
      itemsCreated: total.itemsCreated + Number(provider.items_created ?? 0),
    }), { requestCount: 0, providerCredits: 0, itemsFound: 0, itemsCreated: 0 }),
  };
}
