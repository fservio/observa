import { HttpError } from './http';
import type { AuthUser, Env } from './types';

export const INCIDENT_STATUSES = ['investigating', 'confirmed', 'in_progress', 'normalized', 'closed'] as const;
const confirmedStates = ['confirmed', 'in_progress', 'normalized'];
export interface Incident {
  id: string; tenant_id: string; version: number; title: string; incident_type: string; municipality: string;
  municipality_code: string; affected_areas_json: string; public_message: string; status: string;
  started_at: string; estimated_normalization_at: string | null; normalized_at: string | null;
  confirmation_source: string | null; confirmed_by: string | null; confirmed_at: string | null; valid_until: string | null;
}
function authorize(user: AuthUser) {
  if (!['platform_admin', 'tenant_admin', 'operator'].includes(user.role)) throw new HttpError(403, 'Seu perfil permite apenas consultar incidentes.');
}
function text(input: unknown, name: string, max: number, required = true) {
  if (typeof input !== 'string' || input.length > max || (required && !input.trim())) throw new HttpError(400, `Preencha ${name} corretamente (até ${max} caracteres).`);
  return input.trim();
}
function timestamp(input: unknown, name: string, required = false): string | null {
  if (!required && (input === null || input === '' || input === undefined)) return null;
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{3})?)?(Z|[+-]\d{2}:\d{2})$/u.test(input) || !Number.isFinite(Date.parse(input))) {
    throw new HttpError(400, `Data inválida: ${name}. Informe o fuso horário.`);
  }
  const calendarDay = input.slice(0, 10);
  if (new Date(`${calendarDay}T00:00:00Z`).toISOString().slice(0, 10) !== calendarDay) throw new HttpError(400, `Dia inexistente: ${name}.`);
  return new Date(input).toISOString();
}
export async function listIncidents(env: Env, tenant: string, search = '', status = '', city = '', offset = 0) {
  if (status && !INCIDENT_STATUSES.includes(status as typeof INCIDENT_STATUSES[number])) throw new HttpError(400, 'Situação inválida.');
  return { items: (await env.DB.prepare(`SELECT * FROM operational_incidents WHERE tenant_id = ?
    AND (? = '' OR status = ?) AND (? = '' OR municipality_code = ?)
    AND (? = '' OR instr(lower(title || ' ' || municipality), lower(?)) > 0)
    ORDER BY updated_at DESC, id LIMIT 50 OFFSET ?`).bind(tenant, status, status, city, city, search, search, offset).all<Incident>()).results };
}
export async function incidentDetail(env: Env, tenant: string, id: string) {
  const item = await env.DB.prepare('SELECT * FROM operational_incidents WHERE id = ? AND tenant_id = ?').bind(id, tenant).first<Incident>();
  if (!item) throw new HttpError(404, 'Incidente não encontrado.');
  const events = await env.DB.prepare(`SELECT e.*, COALESCE(u.name, 'Usuário indisponível') AS actor_name FROM incident_events e LEFT JOIN users u ON u.id = e.actor_id AND u.tenant_id = e.tenant_id
    WHERE e.incident_id = ? AND e.tenant_id = ? ORDER BY e.created_at DESC, e.rowid DESC LIMIT 100`).bind(id, tenant).all();
  return { item, events: events.results };
}
export async function saveIncident(env: Env, user: AuthUser, id: string | null, input: Record<string, unknown>) {
  authorize(user);
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Cadastro inválido.');
  const previous = id ? (await incidentDetail(env, user.tenantId, id)).item : null;
  if (previous && previous.version !== input.version) throw new HttpError(409, 'Incidente atualizado por outra pessoa. Recarregue antes de salvar.');
  const title = text(input.title, 'título', 240);
  const type = text(input.incidentType, 'tipo', 40);
  if (!['interruption', 'works', 'normalization', 'other'].includes(type)) throw new HttpError(400, 'Tipo inválido.');
  const status = text(input.status, 'situação', 30);
  if (!INCIDENT_STATUSES.includes(status as typeof INCIDENT_STATUSES[number])) throw new HttpError(400, 'Situação inválida.');
  const cityCode = text(input.municipalityCode, 'município', 7);
  const city = await env.DB.prepare('SELECT name FROM municipalities WHERE ibge_code = ?').bind(cityCode).first<{ name: string }>();
  if (!city) throw new HttpError(400, 'Selecione um município oficial.');
  const areas = text(input.affectedAreas ?? '', 'áreas afetadas', 1000, false);
  const message = text(input.publicMessage ?? '', 'fatos autorizados para comunicação', 4000, false);
  const source = text(input.confirmationSource ?? '', 'fonte da confirmação', 1000, false);
  const note = text(input.note, 'justificativa', 4000);
  const started = timestamp(input.startedAt, 'início', true)!;
  const estimated = timestamp(input.estimatedNormalizationAt, 'previsão');
  const normalized = timestamp(input.normalizedAt, 'normalização');
  const validUntil = timestamp(input.validUntil, 'validade');
  const verified = confirmedStates.includes(status);
  if (verified && (input.confirmed !== true || !source || !message || !validUntil || Date.parse(validUntil) <= Date.now() || Date.parse(validUntil) > Date.now() + 7 * 86400000)) {
    throw new HttpError(400, 'Confirme os fatos, a fonte e uma validade futura de até 7 dias.');
  }
  if ((estimated && estimated < started) || (normalized && (normalized < started || Date.parse(normalized) > Date.now())) || (status === 'normalized' && !normalized)) {
    throw new HttpError(400, 'Confira as datas: a normalização deve ter ocorrido e não pode anteceder o início.');
  }
  const incidentId = id ?? crypto.randomUUID(); const eventId = crypto.randomUUID();
  const data = { title, incident_type: type, municipality: city.name, municipality_code: cityCode, affected_areas_json: JSON.stringify(areas ? [areas] : []),
    public_message: message, status, started_at: started, estimated_normalization_at: estimated, normalized_at: normalized,
    confirmation_source: source, confirmed_by: verified ? user.id : null, confirmed_at: verified ? new Date().toISOString() : null, valid_until: verified ? validUntil : null };
  const entries = Object.entries(data);
  const statements = previous ? [
    env.DB.prepare(`INSERT INTO incident_events (id, tenant_id, incident_id, actor_id, note, before_json, after_json)
      SELECT ?, tenant_id, id, ?, ?, ?, ? FROM operational_incidents WHERE id = ? AND tenant_id = ? AND version = ?`)
      .bind(eventId, user.id, note, JSON.stringify(previous), JSON.stringify(data), incidentId, user.tenantId, previous.version),
    env.DB.prepare(`UPDATE operational_incidents SET ${entries.map(([key]) => `${key} = ?`).join(', ')}, version = version + 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM incident_events WHERE id = ?)`)
      .bind(...entries.map(([, value]) => value), incidentId, user.tenantId, eventId),
  ] : [
    env.DB.prepare(`INSERT INTO operational_incidents (id, tenant_id, created_by, ${entries.map(([key]) => key).join(', ')})
      VALUES (?, ?, ?, ${entries.map(() => '?').join(', ')})`).bind(incidentId, user.tenantId, user.id, ...entries.map(([, value]) => value)),
    env.DB.prepare('INSERT INTO incident_events (id, tenant_id, incident_id, actor_id, note, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(eventId, user.tenantId, incidentId, user.id, note, '{}', JSON.stringify(data)),
  ];
  await env.DB.batch(statements);
  if (!await env.DB.prepare('SELECT id FROM incident_events WHERE id = ?').bind(eventId).first()) throw new HttpError(409, 'O incidente mudou. Recarregue antes de salvar.');
  return incidentDetail(env, user.tenantId, incidentId);
}

export async function mentionIncident(env: Env, tenant: string, mentionId: string) {
  if (!await env.DB.prepare('SELECT id FROM mentions WHERE id = ? AND tenant_id = ?').bind(mentionId, tenant).first()) throw new HttpError(404, 'Menção não encontrada.');
  const link = await env.DB.prepare('SELECT incident_id, version FROM mention_incident_links WHERE mention_id = ? AND tenant_id = ?').bind(mentionId, tenant).first<{ incident_id: string | null; version: number }>();
  const incident = link?.incident_id ? (await incidentDetail(env, tenant, link.incident_id)).item : null;
  const history = await env.DB.prepare(`SELECT e.note, e.created_at, COALESCE(u.name, 'Usuário indisponível') AS actor_name FROM incident_link_events e LEFT JOIN users u ON u.id = e.actor_id AND u.tenant_id = e.tenant_id
    WHERE e.mention_id = ? AND e.tenant_id = ? ORDER BY e.created_at DESC, e.rowid DESC LIMIT 20`).bind(mentionId, tenant).all();
  return { version: link?.version ?? 0, incident, usable: (await operationalContext(env, tenant, mentionId)).length > 0, events: history.results };
}
export async function linkIncident(env: Env, user: AuthUser, mentionId: string, input: Record<string, unknown>) {
  authorize(user);
  if (!input || !Number.isSafeInteger(input.version) || !(input.incidentId === null || typeof input.incidentId === 'string')) throw new HttpError(400, 'Vínculo inválido.');
  const note = text(input.note, 'justificativa do vínculo', 4000);
  const previous = await mentionIncident(env, user.tenantId, mentionId);
  if (previous.version !== input.version) throw new HttpError(409, 'O vínculo mudou. Recarregue a menção.');
  const incident = input.incidentId ? (await incidentDetail(env, user.tenantId, input.incidentId as string)).item : null;
  if (incident && (incident.version !== input.incidentVersion || incident.status === 'closed')) throw new HttpError(409, 'Atualize a seleção do incidente; ele mudou ou foi encerrado.');
  const mention = await env.DB.prepare('SELECT municipality_code FROM mentions WHERE id = ? AND tenant_id = ?').bind(mentionId, user.tenantId).first<{ municipality_code: string | null }>();
  if (incident && (!mention?.municipality_code || mention.municipality_code !== incident.municipality_code)) throw new HttpError(400, 'A menção precisa estar classificada no mesmo município do incidente.');
  const eventId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO incident_link_events (id, tenant_id, mention_id, actor_id, note, before_json, after_json)
      SELECT ?, tenant_id, id, ?, ?, ?, ? FROM mentions WHERE id = ? AND tenant_id = ?
      AND COALESCE((SELECT version FROM mention_incident_links WHERE mention_id = mentions.id), 0) = ?
      AND (? IS NULL OR EXISTS (SELECT 1 FROM operational_incidents i WHERE i.id = ? AND i.tenant_id = mentions.tenant_id
        AND i.version = ? AND i.municipality_code = mentions.municipality_code AND i.status <> 'closed'))`)
      .bind(eventId, user.id, note, JSON.stringify({ incidentId: previous.incident?.id ?? null }), JSON.stringify({ incidentId: input.incidentId }), mentionId, user.tenantId,
        previous.version, incident?.id ?? null, incident?.id ?? null, incident?.version ?? null),
    env.DB.prepare(`INSERT INTO mention_incident_links (mention_id, tenant_id, incident_id, updated_by)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM incident_link_events WHERE id = ?)
      ON CONFLICT(mention_id) DO UPDATE SET incident_id = excluded.incident_id, version = version + 1, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
      .bind(mentionId, user.tenantId, incident?.id ?? null, user.id, eventId),
  ]);
  if (!await env.DB.prepare('SELECT id FROM incident_link_events WHERE id = ?').bind(eventId).first()) throw new HttpError(409, 'Dados alterados durante o vínculo. Recarregue a menção.');
  return mentionIncident(env, user.tenantId, mentionId);
}

// Only explicitly linked, same-tenant, same-city facts approved for communication.
// Private confirmation references and staff identities never enter the model input.
export async function operationalContext(env: Env, tenant: string, mentionId: string) {
  return (await env.DB.prepare(`SELECT i.id, i.version, l.version AS link_version, i.title, i.municipality, i.affected_areas_json,
    i.public_message, i.status, i.confirmed_at, i.valid_until FROM operational_incidents i
    JOIN mention_incident_links l ON l.incident_id = i.id AND l.tenant_id = i.tenant_id
    JOIN mentions m ON m.id = l.mention_id AND m.tenant_id = i.tenant_id AND m.municipality_code = i.municipality_code
    WHERE m.id = ? AND i.tenant_id = ? AND i.status IN ('confirmed', 'in_progress', 'normalized')
    AND i.confirmed_by IS NOT NULL AND i.confirmed_at IS NOT NULL AND trim(i.public_message) <> ''
    AND datetime(i.valid_until) > CURRENT_TIMESTAMP`).bind(mentionId, tenant).all()).results;
}

export function draftContextValidSQL(table: string) {
  const current = `SELECT 1 FROM mention_incident_links l JOIN operational_incidents i ON i.id = l.incident_id AND i.tenant_id = l.tenant_id
    JOIN mentions m ON m.id = l.mention_id AND m.tenant_id = l.tenant_id AND m.municipality_code = i.municipality_code
    WHERE l.mention_id = ${table}.mention_id AND l.tenant_id = ${table}.tenant_id
    AND i.status IN ('confirmed', 'in_progress', 'normalized') AND i.confirmed_by IS NOT NULL
    AND i.confirmed_at IS NOT NULL AND trim(i.public_message) <> '' AND datetime(i.valid_until) > CURRENT_TIMESTAMP`;
  return `((json_array_length(${table}.operational_context_json) = 0 AND NOT EXISTS (${current}))
    OR (json_array_length(${table}.operational_context_json) = 1 AND EXISTS (${current}
      AND i.id = json_extract(${table}.operational_context_json, '$[0].id')
      AND i.version = json_extract(${table}.operational_context_json, '$[0].version')
      AND l.version = json_extract(${table}.operational_context_json, '$[0].link_version'))))`;
}
