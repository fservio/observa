import { caseDetail } from './cases';
import { CATEGORY_LABELS, CLASSIFICATION_POLICY } from './classification-policy';
import { HttpError } from './http';
import type { AuthUser, Env, ClassificationCategoryCode } from './types';

type Row = { id: string; version: number; status: string; category_code: string; municipality_key: string; merged_into: string | null };
type Input = { version?: unknown; note?: unknown; categoryCode?: unknown; municipalityCode?: unknown; severity?: unknown; targetId?: unknown; targetVersion?: unknown; mentionIds?: unknown; title?: unknown };
const active = ['open', 'monitoring', 'awaiting_information', 'responded'];

function validate(user: AuthUser, input: Input) {
  if (!['platform_admin', 'tenant_admin', 'operator'].includes(user.role)) throw new HttpError(403, 'Seu perfil não pode revisar casos.');
  if (!input || !Number.isSafeInteger(input.version) || typeof input.note !== 'string' || !input.note.trim() || input.note.length > 4000) {
    throw new HttpError(400, 'Informe a versão e uma justificativa de até 4.000 caracteres.');
  }
}
async function load(env: Env, tenant: string, id: string, version: unknown) {
  const row = await env.DB.prepare('SELECT * FROM cases WHERE id = ? AND tenant_id = ?').bind(id, tenant).first<Row>();
  if (!row) throw new HttpError(404, 'Caso não encontrado.');
  if (row.version !== version) throw new HttpError(409, 'O caso mudou. Recarregue antes de continuar.');
  if (!active.includes(row.status) || row.merged_into) throw new HttpError(400, 'A operação exige um caso ativo e não incorporado.');
  return row;
}
// Both the snapshot and the transaction guard reject ongoing classification.
// Auditing, moving links, and refreshing aggregates commit together in D1.batch.
const idle = `NOT EXISTS (SELECT 1 FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id
  WHERE cm.case_id = cases.id AND (m.classification_status <> 'completed' OR m.tenant_id <> cases.tenant_id))`;
async function snapshot(env: Env, tenant: string, id: string) {
  const result = await env.DB.prepare(`SELECT m.id, m.category, m.category_code, m.municipality, m.municipality_code,
    m.municipality_key, m.territory, m.severity, m.classification_policy_version, m.human_reviewed_by, m.human_reviewed_at,
    m.classification_status, (SELECT COUNT(*) FROM case_mentions WHERE mention_id = m.id) AS links
    FROM mentions m JOIN case_mentions cm ON cm.mention_id = m.id WHERE cm.case_id = ? AND m.tenant_id = ? LIMIT 501`)
    .bind(id, tenant).all<{ id: string; classification_status: string; links: number }>();
  if (!result.results.length || result.results.length > 500) throw new HttpError(400, 'Esta operação aceita casos com 1 a 500 menções.');
  if (result.results.some((m) => m.classification_status !== 'completed' || m.links !== 1)) {
    throw new HttpError(409, 'Há menções em processamento ou com vínculos inconsistentes. Atualize o caso após a conclusão.');
  }
  return result.results;
}
const gate = 'EXISTS (SELECT 1 FROM case_events WHERE id = ?)';
function refresh(env: Env, tenant: string, id: string, eventId: string) {
  return env.DB.prepare(`UPDATE cases SET grouping_mode = 'manual', version = version + 1, updated_at = CURRENT_TIMESTAMP,
    mention_count = (SELECT COUNT(*) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    severity = COALESCE((SELECT MIN(m.severity) FROM mentions m JOIN case_mentions cm ON cm.mention_id = m.id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id), severity),
    confidence = (SELECT AVG(m.confidence) FROM mentions m JOIN case_mentions cm ON cm.mention_id = m.id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    unique_author_count = (SELECT COUNT(DISTINCT m.channel || ':' || lower(NULLIF(trim(m.author_handle), ''))) FROM mentions m JOIN case_mentions cm ON cm.mention_id = m.id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    source_count = (SELECT COUNT(DISTINCT m.source_id) FROM mentions m JOIN case_mentions cm ON cm.mention_id = m.id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    last_mention_at = (SELECT MAX(datetime(m.captured_at)) FROM mentions m JOIN case_mentions cm ON cm.mention_id = m.id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id),
    pressure_level = 'normal', pressure_score = 0, velocity_6h = 0, baseline_ratio = 0
    WHERE id = ? AND tenant_id = ? AND ${gate}`).bind(id, tenant, eventId);
}
async function verify(env: Env, eventId: string) {
  if (!await env.DB.prepare('SELECT id FROM case_events WHERE id = ?').bind(eventId).first()) {
    throw new HttpError(409, 'O caso ou suas menções mudaram durante a operação. Recarregue e tente novamente.');
  }
}

export async function reviewCase(env: Env, user: AuthUser, id: string, input: Input) {
  validate(user, input);
  const previous = await load(env, user.tenantId, id, input.version);
  const category = typeof input.categoryCode === 'string' && Object.hasOwn(CATEGORY_LABELS, input.categoryCode)
    ? CATEGORY_LABELS[input.categoryCode as ClassificationCategoryCode] : null;
  const severity = CLASSIFICATION_POLICY.severities.find((s) => s.code === input.severity);
  if (!category || !severity || !(input.municipalityCode === null || typeof input.municipalityCode === 'string')) throw new HttpError(400, 'Classificação inválida.');
  const city = input.municipalityCode === null ? null : await env.DB.prepare('SELECT ibge_code, name, territory FROM municipalities WHERE ibge_code = ?')
    .bind(input.municipalityCode as string).first<{ ibge_code: string; name: string; territory: string | null }>();
  if (input.municipalityCode !== null && !city) throw new HttpError(400, 'Selecione um município do cadastro oficial.');
  const mentions = await snapshot(env, user.tenantId, id);
  const eventId = crypto.randomUUID();
  const fields = [category, input.categoryCode as string, city?.name ?? null, city?.ibge_code ?? null,
    city ? `ibge:${city.ibge_code}` : 'unknown', city?.territory ?? null, severity.code];
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO case_events (id, tenant_id, case_id, actor_id, event_type, note, before_json, after_json)
      SELECT ?, tenant_id, id, ?, 'classification_reviewed', ?, ?, ? FROM cases
      WHERE id = ? AND tenant_id = ? AND version = ? AND ${idle}
      AND (SELECT COUNT(*) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id) = ?`)
      .bind(eventId, user.id, (input.note as string).trim(), JSON.stringify({ case: previous, mentions }),
        JSON.stringify({ categoryCode: input.categoryCode, municipalityCode: input.municipalityCode, severity: severity.code, affectedMentions: mentions.length }), id, user.tenantId, previous.version, mentions.length),
    env.DB.prepare(`UPDATE mentions SET category = ?, category_code = ?, municipality = ?, municipality_code = ?, municipality_key = ?, territory = ?, severity = ?,
      human_reviewed_by = ?, human_reviewed_at = CURRENT_TIMESTAMP, classification_policy_version = 'human-v1'
      WHERE tenant_id = ? AND id IN (SELECT mention_id FROM case_mentions WHERE case_id = ?) AND ${gate}`)
      .bind(...fields, user.id, user.tenantId, id, eventId),
    env.DB.prepare(`UPDATE cases SET category = ?, category_code = ?, municipality = ?, municipality_code = ?, municipality_key = ?, territory = ?, severity = ?,
      classification_policy_version = 'human-v1', sla_due_at = CASE WHEN sla_due_at IS NULL THEN datetime(created_at, ?)
      ELSE min(datetime(sla_due_at), datetime(created_at, ?)) END WHERE id = ? AND tenant_id = ? AND ${gate}`)
      .bind(...fields, `+${severity.slaMinutes} minutes`, `+${severity.slaMinutes} minutes`, id, user.tenantId, eventId),
    refresh(env, user.tenantId, id, eventId),
  ]);
  await verify(env, eventId);
  return caseDetail(env, user.tenantId, id);
}

export async function mergeCases(env: Env, user: AuthUser, id: string, input: Input) {
  validate(user, input);
  if (typeof input.targetId !== 'string' || input.targetId === id || !Number.isSafeInteger(input.targetVersion)) throw new HttpError(400, 'Selecione outro caso de destino.');
  const source = await load(env, user.tenantId, id, input.version);
  const target = await load(env, user.tenantId, input.targetId, input.targetVersion);
  if (!source.category_code || source.category_code !== target.category_code || !source.municipality_key || source.municipality_key !== target.municipality_key) {
    throw new HttpError(400, 'Os casos precisam ter a mesma categoria e município. Revise a classificação antes de unir.');
  }
  const members = await snapshot(env, user.tenantId, id);
  const targetMembers = await snapshot(env, user.tenantId, target.id);
  if (members.length + targetMembers.length > 500) throw new HttpError(400, 'O caso resultante não pode exceder 500 menções nesta versão.');
  const eventId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO case_events (id, tenant_id, case_id, actor_id, event_type, note, before_json, after_json)
      SELECT ?, tenant_id, id, ?, 'merged_out', ?, ?, ? FROM cases WHERE id = ? AND tenant_id = ? AND version = ? AND ${idle}
      AND (SELECT COUNT(*) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id) = ?
      AND EXISTS (SELECT 1 FROM cases WHERE id = ? AND tenant_id = ? AND version = ? AND ${idle}
        AND (SELECT COUNT(*) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id) = ?)`)
      .bind(eventId, user.id, (input.note as string).trim(), JSON.stringify({ source, target, mentionIds: members.map((m) => m.id) }),
        JSON.stringify({ mergedInto: target.id }), id, user.tenantId, source.version, members.length, target.id, user.tenantId, target.version, targetMembers.length),
    env.DB.prepare(`INSERT INTO case_events (id, tenant_id, case_id, actor_id, event_type, note, before_json, after_json)
      SELECT ?, tenant_id, ?, actor_id, 'merged_in', note, before_json, after_json FROM case_events WHERE id = ?`)
      .bind(crypto.randomUUID(), target.id, eventId),
    env.DB.prepare(`UPDATE case_mentions SET case_id = ? WHERE case_id = ? AND ${gate}`).bind(target.id, id, eventId),
    env.DB.prepare(`UPDATE cases SET status = 'dismissed', merged_into = ? WHERE id = ? AND tenant_id = ? AND ${gate}`).bind(target.id, id, user.tenantId, eventId),
    env.DB.prepare(`UPDATE cases SET status = CASE WHEN status = 'responded' THEN 'monitoring' ELSE status END,
      sla_due_at = (SELECT MIN(datetime(sla_due_at)) FROM cases WHERE id IN (?, ?) AND tenant_id = ?)
      WHERE id = ? AND tenant_id = ? AND ${gate}`).bind(id, target.id, user.tenantId, target.id, user.tenantId, eventId),
    refresh(env, user.tenantId, id, eventId), refresh(env, user.tenantId, target.id, eventId),
  ]);
  await verify(env, eventId);
  return caseDetail(env, user.tenantId, target.id);
}

export async function splitCase(env: Env, user: AuthUser, id: string, input: Input) {
  validate(user, input);
  const source = await load(env, user.tenantId, id, input.version);
  if (!Array.isArray(input.mentionIds) || !input.mentionIds.length || input.mentionIds.length > 100 || input.mentionIds.some((v) => typeof v !== 'string') ||
    new Set(input.mentionIds).size !== input.mentionIds.length || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 240) {
    throw new HttpError(400, 'Informe um título de até 240 caracteres e selecione de 1 a 100 menções distintas.');
  }
  const members = await snapshot(env, user.tenantId, id);
  const ids = input.mentionIds as string[];
  if (ids.length >= members.length || ids.some((selected) => !members.some((m) => m.id === selected))) throw new HttpError(400, 'Selecione apenas parte das menções deste caso.');
  const eventId = crypto.randomUUID(); const newId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO case_events (id, tenant_id, case_id, actor_id, event_type, note, before_json, after_json)
      SELECT ?, tenant_id, id, ?, 'split_out', ?, ?, ? FROM cases WHERE id = ? AND tenant_id = ? AND version = ? AND ${idle}
      AND (SELECT COUNT(*) FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id) = ?`)
      .bind(eventId, user.id, (input.note as string).trim(), JSON.stringify({ source, mentionIds: ids }), JSON.stringify({ newCaseId: newId }), id, user.tenantId, source.version, members.length),
    env.DB.prepare(`INSERT INTO cases (id, tenant_id, title, summary, category, category_code, severity, municipality, municipality_code,
      municipality_key, territory, status, assigned_to, sla_due_at, classification_policy_version, grouping_mode)
      SELECT ?, tenant_id, ?, summary, category, category_code, severity, municipality, municipality_code, municipality_key, territory,
      'open', assigned_to, sla_due_at, classification_policy_version, 'manual' FROM cases WHERE id = ? AND tenant_id = ? AND ${gate}`)
      .bind(newId, input.title.trim(), id, user.tenantId, eventId),
    env.DB.prepare(`INSERT INTO case_events (id, tenant_id, case_id, actor_id, event_type, note, before_json, after_json)
      SELECT ?, tenant_id, ?, actor_id, 'split_in', note, before_json, after_json FROM case_events WHERE id = ?`)
      .bind(crypto.randomUUID(), newId, eventId),
    // JSON avoids D1's bound-parameter limit for a 100-mention selection.
    env.DB.prepare(`UPDATE case_mentions SET case_id = ? WHERE case_id = ? AND mention_id IN (SELECT value FROM json_each(?)) AND ${gate}`)
      .bind(newId, id, JSON.stringify(ids), eventId),
    refresh(env, user.tenantId, id, eventId), refresh(env, user.tenantId, newId, eventId),
  ]);
  await verify(env, eventId);
  return caseDetail(env, user.tenantId, newId);
}
