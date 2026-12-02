import { HttpError } from "./http";
import type { AuthUser, Env } from "./types";

export const CASE_STATUSES = ["open", "monitoring", "awaiting_information", "responded", "resolved", "dismissed"] as const;
type CaseStatus = typeof CASE_STATUSES[number];
interface CaseRow {
  id: string; tenant_id: string; title: string; status: CaseStatus; version: number;
  sla_due_at: string | null; mention_count: number;
  assigned_to: string | null; first_response_at: string | null; resolved_at: string | null; merged_into: string | null;
}
const transitions: Record<CaseStatus, readonly CaseStatus[]> = {
  open: ["monitoring", "awaiting_information", "responded", "resolved", "dismissed"],
  monitoring: ["awaiting_information", "responded", "resolved", "dismissed"],
  awaiting_information: ["monitoring", "responded", "resolved", "dismissed"],
  responded: ["monitoring", "awaiting_information", "resolved", "dismissed"],
  resolved: ["open"], dismissed: ["open"],
};

export async function listCases(env: Env, tenantId: string, status: string | null, search: string, offset: number) {
  if (status && !CASE_STATUSES.includes(status as CaseStatus)) throw new HttpError(400, "Status inválido.");
  const rows = await env.DB.prepare(`SELECT c.id, c.title, c.summary, c.category, c.severity, c.municipality, c.territory,
    c.status, c.assigned_to, u.name AS assigned_name, c.version, c.sla_due_at, c.first_response_at, c.resolved_at,
    c.created_at, c.updated_at, c.mention_count, c.category_code, c.municipality_code, c.grouping_mode, c.merged_into FROM cases c LEFT JOIN users u ON u.id = c.assigned_to AND u.tenant_id = c.tenant_id
    WHERE c.tenant_id = ? AND (? IS NULL OR c.status = ?) AND (? = '' OR instr(lower(c.title || ' ' || COALESCE(c.municipality, '')), lower(?)) > 0)
    ORDER BY CASE WHEN c.status IN ('resolved', 'dismissed') THEN 1 ELSE 0 END, c.severity, c.created_at DESC, c.id LIMIT 50 OFFSET ?`)
    .bind(tenantId, status, status, search, search, offset).all();
  return { items: rows.results, offset };
}

export async function caseDetail(env: Env, tenantId: string, caseId: string) {
  const item = await env.DB.prepare(`SELECT c.*, u.name AS assigned_name FROM cases c LEFT JOIN users u ON u.id = c.assigned_to AND u.tenant_id = c.tenant_id
    WHERE c.id = ? AND c.tenant_id = ?`).bind(caseId, tenantId).first<CaseRow>();
  if (!item) throw new HttpError(404, "Caso não encontrado.", "case_not_found");
  const [events, mentions] = await Promise.all([
    env.DB.prepare(`SELECT e.id, e.event_type, e.note, e.before_json, e.after_json, e.created_at, COALESCE(u.name, 'Usuário indisponível') AS actor_name
      FROM case_events e LEFT JOIN users u ON u.id = e.actor_id AND u.tenant_id = e.tenant_id WHERE e.case_id = ? AND e.tenant_id = ? ORDER BY e.created_at DESC, e.rowid DESC LIMIT 100`)
      .bind(caseId, tenantId).all(),
    env.DB.prepare(`SELECT m.id, m.title, m.content, m.channel, m.canonical_url, m.published_at FROM mentions m
      JOIN case_mentions cm ON cm.mention_id = m.id WHERE cm.case_id = ? AND m.tenant_id = ? ORDER BY m.captured_at DESC LIMIT 100`)
      .bind(caseId, tenantId).all(),
  ]);
  return { item, events: events.results, mentions: mentions.results };
}

export async function caseAssignees(env: Env, tenantId: string) {
  return (await env.DB.prepare(`SELECT id, name FROM users WHERE tenant_id = ? AND status = 'active'
    AND role IN ('platform_admin', 'tenant_admin', 'operator') ORDER BY name`).bind(tenantId).all()).results;
}

export async function updateCase(env: Env, user: AuthUser, caseId: string, input: { version?: unknown; status?: unknown; assignedTo?: unknown; note?: unknown }) {
  if (!input || !Number.isSafeInteger(input.version) || typeof input.note !== "string" || !input.note.trim() || input.note.length > 4000) {
    throw new HttpError(400, "Informe uma justificativa de até 4.000 caracteres e a versão do caso.", "invalid_case_update");
  }
  const previous = await env.DB.prepare("SELECT * FROM cases WHERE id = ? AND tenant_id = ?")
    .bind(caseId, user.tenantId).first<CaseRow>();
  if (!previous) throw new HttpError(404, "Caso não encontrado.", "case_not_found");
  if (previous.merged_into) throw new HttpError(400, "Este caso foi incorporado. Continue no caso de destino.");
  if (previous.version !== input.version) throw new HttpError(409, "O caso foi atualizado por outra pessoa. Recarregue antes de salvar.", "case_conflict");
  const status = input.status === undefined ? previous.status : input.status as CaseStatus;
  if (!CASE_STATUSES.includes(status) || (status !== previous.status && !transitions[previous.status].includes(status))) {
    throw new HttpError(400, "Transição de status inválida. Casos encerrados precisam ser reabertos primeiro.", "invalid_transition");
  }
  const assignedTo = input.assignedTo === undefined ? previous.assigned_to : input.assignedTo;
  if (assignedTo !== null && typeof assignedTo !== "string") throw new HttpError(400, "Responsável inválido.");
  if (assignedTo) {
    const assignee = await env.DB.prepare(`SELECT id FROM users WHERE id = ? AND tenant_id = ? AND status = 'active'
      AND role IN ('platform_admin', 'tenant_admin', 'operator')`).bind(assignedTo, user.tenantId).first();
    if (!assignee) throw new HttpError(400, "Selecione um responsável ativo desta concessionária.", "invalid_assignee");
  }
  const eventId = crypto.randomUUID();
  const note = input.note.trim();
  // The guarded event insert and update are one transaction: stale clients do
  // not overwrite changes or create misleading audit events.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO case_events (id, tenant_id, case_id, actor_id, event_type, note, before_json, after_json)
      SELECT ?, tenant_id, id, ?, ?, ?, ?, ? FROM cases WHERE id = ? AND tenant_id = ? AND version = ?`)
      .bind(eventId, user.id, status === previous.status ? "updated" : status === "open" ? "reopened" : "status_changed", note,
        JSON.stringify({ status: previous.status, assignedTo: previous.assigned_to }), JSON.stringify({ status, assignedTo }), caseId, user.tenantId, input.version as number),
    env.DB.prepare(`UPDATE cases SET status = ?, assigned_to = ?, version = version + 1,
      first_response_at = CASE WHEN ? = 'responded' THEN COALESCE(first_response_at, CURRENT_TIMESTAMP) ELSE first_response_at END,
      resolved_at = CASE WHEN ? = 'resolved' THEN COALESCE(resolved_at, CURRENT_TIMESTAMP) WHEN ? = 'open' THEN NULL ELSE resolved_at END,
      updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ? AND version = ?`)
      .bind(status, assignedTo as string | null, status, status, status, caseId, user.tenantId, input.version as number),
  ]);
  const event = await env.DB.prepare("SELECT id FROM case_events WHERE id = ?").bind(eventId).first();
  if (!event) throw new HttpError(409, "O caso mudou durante a edição. Recarregue e tente novamente.", "case_conflict");
  return caseDetail(env, user.tenantId, caseId);
}
