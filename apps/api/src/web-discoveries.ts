import { requireRole } from './auth';
import { HttpError } from './http';
import type { AuthUser, Env, MonitoringTerm } from './types';
import { matchMonitoringTerms, sha256 } from './collectors/common';
import { webSearchTerms } from './collectors/openai-search';

export async function listWebDiscoveries(env: Env, tenantId: string, status = 'pending') {
  if (!['pending', 'accepted', 'dismissed'].includes(status)) throw new HttpError(400, 'Situação inválida.');
  return (await env.DB.prepare(`SELECT d.id, d.canonical_url, d.title, d.status, d.created_at, d.mention_id, s.name AS source_name,
    json_extract(s.config_json,'$.automatic') AS automatic, COALESCE(i.state,b.state) AS reading_state, COALESCE(i.last_error,b.last_error) AS reading_error
    FROM web_discoveries d JOIN sources s ON s.id = d.source_id AND s.tenant_id = d.tenant_id
    LEFT JOIN web_backlog b ON b.tenant_id=d.tenant_id AND b.source_id=d.source_id AND b.url=d.canonical_url
    LEFT JOIN instagram_backlog i ON i.tenant_id=d.tenant_id AND i.source_id=d.source_id AND i.canonical_url=d.canonical_url
    WHERE d.tenant_id = ? AND d.status = ? AND s.deleted_at IS NULL
      AND NOT (d.status='pending' AND COALESCE(json_extract(s.config_json,'$.automatic'),0)=1 AND COALESCE(i.state,b.state,'pending') IN ('filtered','processed'))
    ORDER BY d.created_at, d.id LIMIT 100`).bind(tenantId, status).all()).results;
}
export async function reviewWebDiscovery(env: Env, user: AuthUser, id: string, body: { action?: unknown; content?: unknown; title?: unknown; confirmed?: unknown }) {
  requireRole(user, ['platform_admin', 'tenant_admin', 'operator']);
  const row = await env.DB.prepare('SELECT * FROM web_discoveries WHERE id = ? AND tenant_id = ?').bind(id, user.tenantId)
    .first<{ source_id: string; canonical_url: string; title: string; status: string }>();
  if (!row) throw new HttpError(404, 'Descoberta não encontrada.');
  if (row.status !== 'pending') throw new HttpError(409, 'Esta descoberta já foi revisada. Atualize a lista.');
  if (body.action !== 'accept' && body.action !== 'dismiss') throw new HttpError(400, 'Ação inválida.');
  const statements: D1PreparedStatement[] = [];
  if (body.action === 'accept') {
    const instagram = await env.DB.prepare("SELECT id FROM sources WHERE id=? AND tenant_id=? AND json_extract(config_json,'$.target')='instagram'").bind(row.source_id,user.tenantId).first();
    if (instagram) throw new HttpError(400,'Publicações Instagram exigem validação automática da legenda original. O resumo da busca não pode ser incorporado manualmente.');
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (body.confirmed !== true || content.length < 20 || content.length > 30000 || !title || title.length > 500) throw new HttpError(400, 'Confirme a leitura da fonte, informe o título e o conteúdo original (20–30.000 caracteres).');
    const terms = (await env.DB.prepare("SELECT * FROM monitoring_terms WHERE tenant_id = ? AND status = 'active'").bind(user.tenantId).all<MonitoringTerm>()).results;
    const matched = matchMonitoringTerms(`${title} ${content}`, 'web', webSearchTerms(terms).map(t => ({ ...t, channels_json: '["web"]' })));
    if (matched === null) throw new HttpError(400, 'O conteúdo não corresponde aos termos atuais ou contém termo de exclusão. Revise ou descarte.');
    const mentionId = crypto.randomUUID();
    statements.push(env.DB.prepare(`INSERT OR IGNORE INTO mentions (id, tenant_id, source_id, external_id, canonical_url, title, content, content_hash, channel, matched_terms_json)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'web', ? WHERE EXISTS (SELECT 1 FROM web_discoveries WHERE id = ? AND tenant_id = ? AND status = 'pending')
      AND NOT EXISTS (SELECT 1 FROM mentions WHERE tenant_id = ? AND canonical_url = ?)`)
      .bind(mentionId, user.tenantId, row.source_id, row.canonical_url, row.canonical_url, title, content, await sha256(`${row.canonical_url}\n${content}`), JSON.stringify(matched), id, user.tenantId, user.tenantId, row.canonical_url));
  }
  statements.push(env.DB.prepare(`UPDATE web_discoveries SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
    mention_id = CASE WHEN ? = 'accepted' THEN (SELECT id FROM mentions WHERE tenant_id = ? AND canonical_url = ? LIMIT 1) ELSE NULL END
    WHERE id = ? AND tenant_id = ? AND status = 'pending'`)
    .bind(body.action === 'accept' ? 'accepted' : 'dismissed', user.id, body.action === 'accept' ? 'accepted' : 'dismissed', user.tenantId, row.canonical_url, id, user.tenantId));
  statements.push(env.DB.prepare(`INSERT OR IGNORE INTO work_jobs (id, tenant_id, kind, mention_id, trigger_type)
    SELECT 'classify:' || mention_id, tenant_id, 'classify_mention', mention_id, 'manual' FROM web_discoveries
    WHERE id = ? AND tenant_id = ? AND status = 'accepted' AND mention_id IS NOT NULL`).bind(id, user.tenantId));
  statements.push(env.DB.prepare(`INSERT OR IGNORE INTO audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, metadata_json)
    SELECT 'discovery-review:' || id, tenant_id, reviewed_by, 'discovery.' || status, 'web_discovery', id, '{}' FROM web_discoveries
    WHERE id = ? AND tenant_id = ? AND status <> 'pending'`).bind(id, user.tenantId));
  await env.DB.batch(statements);
  return { ok: true };
}
