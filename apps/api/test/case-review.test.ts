import { describe, expect, it } from 'vitest';
import { testDatabase } from './database';
import { reviewCase, mergeCases, splitCase } from '../src/case-review';
import { updateCase } from '../src/cases';
import { classifyStoredMention, persistClassification } from '../src/classification-service';
import { getDashboardSummary } from '../src/data';
import type { AuthUser, ComplaintClassification } from '../src/types';

const user = { id: 'user-a', tenantId: 'a', role: 'operator' } as AuthUser;
const raw: ComplaintClassification = { relevant: true, kind: 'complaint', category: 'Falta de água', severity: 'P3', confidence: .9,
  municipality: 'Teresina', territory: null, sentiment: 'negative', summary: 'Sem água', evidence: ['Sem água'], riskFlags: [], requiresHumanReview: true };
async function fixture() {
  const db = testDatabase();
  db.sqlite.exec(`UPDATE users SET role = 'operator';
    INSERT INTO mentions (id, tenant_id, content, content_hash, channel, published_at) VALUES
    ('m1', 'a', 'Sem água', '1', 'rss', CURRENT_TIMESTAMP), ('m2', 'a', 'Sem água', '2', 'rss', CURRENT_TIMESTAMP), ('m3', 'a', 'Sem água', '3', 'rss', CURRENT_TIMESTAMP);`);
  const first = await persistClassification(db.env, 'a', 'm1', raw);
  await persistClassification(db.env, 'a', 'm2', raw);
  await persistClassification(db.env, 'a', 'm3', raw);
  const caseId = first.caseId!;
  const version = () => Number(db.sqlite.prepare('SELECT version FROM cases WHERE id = ?').get(caseId)?.version);
  return { ...db, caseId, version };
}

describe('human case review', () => {
  it('corrects all linked mentions, updates BI, retains evidence, and blocks AI overwrites', async () => {
    const { env, sqlite, caseId, version } = await fixture();
    try {
      const priorDue = String(sqlite.prepare('SELECT sla_due_at FROM cases WHERE id = ?').get(caseId)?.sla_due_at);
      const result = await reviewCase(env, user, caseId, { version: version(), categoryCode: 'leak', municipalityCode: '2207702', severity: 'P1', note: 'Vazamento em Parnaíba confirmado pela triagem.' });
      expect(result.item).toMatchObject({ category: 'Vazamento', severity: 'P1', municipality: 'Parnaíba', grouping_mode: 'manual', mention_count: 3 });
      const mentions = sqlite.prepare('SELECT * FROM mentions').all();
      expect(mentions.every((m) => m.category_code === 'leak' && m.municipality_code === '2207702' && m.human_reviewed_by === user.id)).toBe(true);
      expect(mentions.every((m) => m.classification_evidence_json === '["Sem água"]')).toBe(true);
      const event = sqlite.prepare('SELECT before_json FROM case_events').get();
      expect(JSON.parse(String(event?.before_json)).mentions).toHaveLength(3);
      expect(new Date(String(result.item.sla_due_at).replace(' ', 'T') + 'Z').getTime()).toBeLessThan(new Date(priorDue).getTime());
      await expect(classifyStoredMention(env, 'a', 'm1', user.id)).rejects.toThrow('revisada');
      await expect(persistClassification(env, 'a', 'm1', raw)).rejects.toThrow('revisada');
      const dashboard = await getDashboardSummary(env, 'a', '7');
      expect(dashboard.categories).toEqual([{ label: 'Vazamento', value: 3 }]);
      expect(dashboard.municipalities[0]).toMatchObject({ label: 'Parnaíba', complaints: 3, highRisk: 3 });
      const due = result.item.sla_due_at;
      const lowered = await reviewCase(env, user, caseId, { version: version(), categoryCode: 'leak', municipalityCode: null, severity: 'P4', note: 'Local não confirmado; revisão de prioridade.' });
      expect(lowered.item.sla_due_at).toBe(due);
      expect(lowered.item).toMatchObject({ municipality: null, municipality_key: 'unknown' });
    } finally { sqlite.close(); }
  });

  it('splits and merges without losing drafts, duplicating mentions, or resetting deadlines', async () => {
    const { env, sqlite, caseId, version } = await fixture();
    try {
      sqlite.exec(`INSERT INTO ai_runs (id, tenant_id, user_id, task, model, prompt_version, status) VALUES ('ai', 'a', 'user-a', 'draft', 'test', 'test', 'completed');
        INSERT INTO mention_response_drafts (id, tenant_id, mention_id, ai_run_id, format, content, created_by) VALUES ('draft', 'a', 'm1', 'ai', 'instagram_comment', 'Texto preservado', 'user-a');`);
      const due = sqlite.prepare('SELECT sla_due_at FROM cases WHERE id = ?').get(caseId)?.sla_due_at;
      const split = await splitCase(env, user, caseId, { version: version(), mentionIds: ['m1'], title: 'Problema localizado', note: 'Outro bairro.' });
      const targetId = split.item.id;
      expect(split.item).toMatchObject({ status: 'open', mention_count: 1, grouping_mode: 'manual', first_response_at: null, sla_due_at: due });
      expect(sqlite.prepare('SELECT mention_count FROM cases WHERE id = ?').get(caseId)?.mention_count).toBe(2);
      const beforeMergeCount = (await getDashboardSummary(env, 'a', '7')).kpis.mentions;
      const merged = await mergeCases(env, user, caseId, { version: version(), targetId, targetVersion: split.item.version, note: 'Mesmo incidente confirmado.' });
      expect(merged.item.mention_count).toBe(3);
      expect(sqlite.prepare('SELECT status, mention_count, merged_into FROM cases WHERE id = ?').get(caseId)).toMatchObject({ status: 'dismissed', mention_count: 0, merged_into: targetId });
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_mentions').get()?.n).toBe(3);
      expect(sqlite.prepare('SELECT content FROM mention_response_drafts').get()?.content).toBe('Texto preservado');
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_events').get()?.n).toBe(4);
      const dashboard = await getDashboardSummary(env, 'a', '7');
      expect(dashboard.kpis.mentions).toBe(beforeMergeCount);
      expect(dashboard.severities.reduce((sum, row) => sum + Number(row.value), 0)).toBe(1);
      await expect(updateCase(env, user, caseId, { version: version(), status: 'open', note: 'Reabrir' })).rejects.toThrow('incorporado');
      sqlite.exec("INSERT INTO mentions (id, tenant_id, content, content_hash, channel) VALUES ('new', 'a', 'Sem água', 'new', 'rss')");
      const automatic = await persistClassification(env, 'a', 'new', raw);
      expect(automatic.caseId).not.toBe(targetId);
      expect(automatic.caseId).not.toBe(caseId);
    } finally { sqlite.close(); }
  });

  it('rejects unauthorized, stale, invalid, cross-tenant and processing operations without writes', async () => {
    const { env, sqlite, caseId, version } = await fixture();
    try {
      const input = { version: version(), categoryCode: 'leak', municipalityCode: '2211001', severity: 'P2', note: 'Conferido.' };
      await expect(reviewCase(env, { ...user, role: 'director' }, caseId, input)).rejects.toThrow('perfil');
      await expect(reviewCase(env, { ...user, tenantId: 'b' }, caseId, input)).rejects.toThrow('não encontrado');
      await expect(reviewCase(env, user, caseId, { ...input, version: -1 })).rejects.toThrow('mudou');
      await expect(reviewCase(env, user, caseId, { ...input, categoryCode: '__proto__' })).rejects.toThrow('inválida');
      await expect(reviewCase(env, user, caseId, { ...input, municipalityCode: 'invalid' })).rejects.toThrow('município');
      await expect(splitCase(env, user, caseId, { ...input, mentionIds: ['m1', 'm2', 'm3'], title: 'Todos' })).rejects.toThrow('parte');
      await expect(splitCase(env, user, caseId, { ...input, mentionIds: ['unknown'], title: 'Inválido' })).rejects.toThrow('parte');
      sqlite.exec("UPDATE mentions SET classification_status = 'processing' WHERE id = 'm1'");
      await expect(reviewCase(env, user, caseId, input)).rejects.toThrow('processamento');
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_events').get()?.n).toBe(0);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_mentions').get()?.n).toBe(3);
    } finally { sqlite.close(); }
  });

  it('permits only one simultaneous split and rolls back all work if a transaction fails', async () => {
    const { env, sqlite, caseId, version } = await fixture();
    try {
      const input = { version: version(), mentionIds: ['m1'], title: 'Separado', note: 'Triagem.' };
      const results = await Promise.allSettled([splitCase(env, user, caseId, input), splitCase(env, user, caseId, input)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM cases').get()?.n).toBe(2);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_events').get()?.n).toBe(2);
      sqlite.exec("CREATE TRIGGER fail_move BEFORE UPDATE ON case_mentions BEGIN SELECT RAISE(ABORT, 'forced failure'); END");
      await expect(splitCase(env, user, caseId, { ...input, version: version(), mentionIds: ['m2'] })).rejects.toThrow('forced failure');
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM cases').get()?.n).toBe(2);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_events').get()?.n).toBe(2);
    } finally { sqlite.close(); }
  });
});
