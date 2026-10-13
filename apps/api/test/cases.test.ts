import { describe, expect, it } from "vitest";
import { testDatabase } from "./database";
import { caseDetail, updateCase } from "../src/cases";
import { persistClassification } from "../src/classification-service";
import type { AuthUser, ComplaintClassification } from "../src/types";
const user = { id: 'user-a', tenantId: 'a', role: 'operator' } as AuthUser;
describe('case workflow', () => {
  it('tracks ownership, response, resolution, reopening and rejects stale edits', async () => {
    const { env, sqlite } = testDatabase();
    try {
      sqlite.exec("UPDATE users SET role = 'operator'; INSERT INTO cases (id, tenant_id, title, category, severity) VALUES ('case', 'a', 'Falta de água', 'Falta de água', 'P2');");
      await expect(updateCase(env, user, 'case', { version: 0, status: 'resolved', note: '' })).rejects.toThrow();
      await updateCase(env, user, 'case', { version: 0, status: 'responded', assignedTo: 'user-a', note: 'Resposta enviada pela equipe.' });
      await expect(updateCase(env, user, 'case', { version: 0, status: 'resolved', note: 'Antigo' })).rejects.toThrow('outra pessoa');
      await updateCase(env, user, 'case', { version: 1, status: 'resolved', note: 'Normalização confirmada pela operação.' });
      await expect(updateCase(env, user, 'case', { version: 2, status: 'responded', note: 'Inválido' })).rejects.toThrow('reabertos');
      await updateCase(env, user, 'case', { version: 2, status: 'open', note: 'Novo relato recebido.' });
      const detail = await caseDetail(env, 'a', 'case');
      expect(detail.item).toMatchObject({ status: 'open', version: 3, assigned_to: 'user-a', resolved_at: null });
      expect(detail.item.first_response_at).not.toBeNull();
      expect(detail.events).toHaveLength(3);
      await expect(caseDetail(env, 'b', 'case')).rejects.toThrow('não encontrado');
    } finally { sqlite.close(); }
  });
  it('atomically groups simultaneous classifications into one case', async () => {
    const { env, sqlite } = testDatabase();
    try {
      sqlite.exec("INSERT INTO mentions (id, tenant_id, content, content_hash, channel) VALUES ('m1', 'a', 'Sem água', '1', 'rss'), ('m2', 'a', 'Sem água', '2', 'rss');");
      const raw: ComplaintClassification = { relevant: true, kind: 'complaint', category: 'Falta de água', severity: 'P3', confidence: .9,
        municipality: 'Teresina', territory: null, sentiment: 'negative', summary: 'Sem água', evidence: ['Sem água'], riskFlags: [], requiresHumanReview: true };
      const results = await Promise.all(['m1', 'm2'].map((id) => persistClassification(env, 'a', id, raw)));
      expect(results[0].caseId).toBe(results[1].caseId);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM cases').get()?.n).toBe(1);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_mentions').get()?.n).toBe(2);
      await persistClassification(env, 'a', 'm1', raw);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM case_mentions').get()?.n).toBe(2);
    } finally { sqlite.close(); }
  });
});
