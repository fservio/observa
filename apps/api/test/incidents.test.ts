import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDatabase } from './database';
import { saveIncident, linkIncident, operationalContext, listIncidents, incidentDetail } from '../src/incidents';
import { createSession, sessionCookie } from '../src/auth';
import worker from '../src/index';
import type { AuthUser } from '../src/types';
const user = { id: 'user-a', tenantId: 'a', role: 'operator' } as AuthUser;
const input = () => ({ title: 'Manutenção localizada', incidentType: 'works', municipalityCode: '2211001', affectedAreas: 'Bairro Centro',
  publicMessage: 'Manutenção em execução apenas no bairro Centro.', status: 'confirmed', startedAt: new Date(Date.now() - 3600000).toISOString(),
  validUntil: new Date(Date.now() + 86400000).toISOString(), confirmationSource: 'Boletim interno 123 / setor operacional', note: 'Confirmado com a operação.', confirmed: true });
function seed(sqlite: ReturnType<typeof testDatabase>['sqlite']) {
  sqlite.exec(`UPDATE users SET role = 'operator', can_approve = 1; INSERT INTO mentions (id, tenant_id, content, content_hash, channel, municipality_code)
    VALUES ('m', 'a', 'Sem água', 'm', 'instagram', '2211001'), ('other', 'b', 'Outra empresa', 'other', 'rss', '2211001'), ('unknown', 'a', 'Sem local', 'unknown', 'rss', NULL);`);
}
afterEach(() => vi.unstubAllGlobals());
describe('operational incidents', () => {
  it('records confirmation, audit and optimistic edits; pending, expired and withdrawn facts are excluded', async () => {
    const { env, sqlite } = testDatabase(); seed(sqlite);
    try {
      const data = input();
      const created = await saveIncident(env, user, null, { ...data, status: 'investigating', confirmed: false });
      const id = created.item.id;
      await linkIncident(env, user, 'm', { version: 0, incidentId: id, incidentVersion: 0, note: 'Mesmo bairro e período.' });
      expect(await operationalContext(env, 'a', 'm')).toEqual([]);
      await saveIncident(env, user, id, { ...data, version: 0 });
      const facts = await operationalContext(env, 'a', 'm');
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ id, version: 1, public_message: data.publicMessage });
      expect(JSON.stringify(facts)).not.toContain(data.confirmationSource);
      expect(JSON.stringify(facts)).not.toContain('user-a');
      await expect(saveIncident(env, user, id, { ...data, version: 0 })).rejects.toThrow('outra pessoa');
      expect((await incidentDetail(env, 'a', id)).events).toHaveLength(2);
      sqlite.prepare("UPDATE operational_incidents SET valid_until = '2000-01-01T00:00:00Z' WHERE id = ?").run(id);
      expect(await operationalContext(env, 'a', 'm')).toEqual([]);
      await saveIncident(env, user, id, { ...data, version: 1, status: 'closed' });
      expect(await operationalContext(env, 'a', 'm')).toEqual([]);
      expect((await listIncidents(env, 'a')).items).toHaveLength(1);
    } finally { sqlite.close(); }
  });
  it('rejects forged confirmation, invalid dates, other tenants and incompatible geography', async () => {
    const { env, sqlite } = testDatabase(); seed(sqlite);
    try {
      const data = input();
      for (const delta of [{ confirmed: false }, { confirmationSource: '' }, { publicMessage: '' }, { validUntil: '2000-01-01T00:00:00Z' },
        { validUntil: new Date(Date.now() + 8 * 86400000).toISOString() }, { status: 'normalized', normalizedAt: null }]) {
        await expect(saveIncident(env, user, null, { ...data, ...delta })).rejects.toThrow();
      }
      await expect(saveIncident(env, { ...user, role: 'technician' }, null, data)).rejects.toThrow('consultar');
      const created = await saveIncident(env, user, null, data);
      await expect(incidentDetail(env, 'b', created.item.id)).rejects.toThrow('não encontrado');
      const link = { incidentId: created.item.id, incidentVersion: 0, version: 0, note: 'Mesmo problema.' };
      await expect(linkIncident(env, user, 'other', link)).rejects.toThrow('não encontrada');
      await expect(linkIncident(env, user, 'unknown', link)).rejects.toThrow('mesmo município');
      await linkIncident(env, user, 'm', link);
      sqlite.exec("UPDATE mentions SET municipality_code = '2207702' WHERE id = 'm'");
      expect(await operationalContext(env, 'a', 'm')).toEqual([]);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM incident_link_events').get()?.n).toBe(1);
    } finally { sqlite.close(); }
  });
  it('only commits one concurrent edit and records link removal without deleting its history', async () => {
    const { env, sqlite } = testDatabase(); seed(sqlite);
    try {
      const data = input(); const { item } = await saveIncident(env, user, null, data);
      const results = await Promise.allSettled([saveIncident(env, user, item.id, { ...data, version: 0 }), saveIncident(env, user, item.id, { ...data, version: 0 })]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await incidentDetail(env, 'a', item.id)).events).toHaveLength(2);
      await linkIncident(env, user, 'm', { version: 0, incidentId: item.id, incidentVersion: 1, note: 'Ligação validada.' });
      await expect(linkIncident(env, user, 'm', { version: 0, incidentId: null, note: 'Antigo' })).rejects.toThrow('mudou');
      await linkIncident(env, user, 'm', { version: 1, incidentId: null, note: 'Relação descartada.' });
      expect(await operationalContext(env, 'a', 'm')).toEqual([]);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM incident_link_events').get()?.n).toBe(2);
    } finally { sqlite.close(); }
  });
  it('feeds only stored public facts to AI and blocks approval and export validation after a change', async () => {
    const { env, sqlite } = testDatabase(); seed(sqlite); env.OPENAI_API_KEY = 'test'; env.WEB_ORIGIN = 'https://app.test';
    try {
      const token = await createSession(env, user.id);
      const send = (path: string, method = 'GET', body?: unknown) => worker.fetch(new Request(`https://app.test${path}`, { method,
        headers: { Origin: env.WEB_ORIGIN, Cookie: sessionCookie(token, env), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
      expect((await worker.fetch(new Request('https://app.test/api/incidents'), env)).status).toBe(401);
      sqlite.exec("UPDATE users SET role = 'director'");
      expect((await send('/api/incidents', 'POST', input())).status).toBe(403);
      expect((await send('/api/incidents')).status).toBe(200);
      sqlite.exec("UPDATE users SET role = 'operator', can_approve = 1");
      const created = await send('/api/incidents', 'POST', input()); expect(created.status).toBe(201);
      const { item } = await created.json() as { item: { id: string } };
      expect((await send('/api/mentions/m/incident', 'POST', { version: 0, incidentId: item.id, incidentVersion: 0, note: 'Conferido.' })).status).toBe(200);
      vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: RequestInit) => {
        const payload = JSON.parse(init.body as string); const context = JSON.parse(payload.input).verifiedOperationalContext;
        expect(context).toHaveLength(1); expect(context[0]).toContain(input().publicMessage);
        expect(init.body).not.toContain('Boletim interno'); expect(init.body).not.toContain('FATO FORJADO');
        return Response.json({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({ response: 'Manutenção localizada.', confirmedFacts: [], unconfirmedPoints: [], warnings: [], sourcesUsed: [item.id] }) }] }] });
      }));
      const response = await send('/api/ai/draft', 'POST', { mentionId: 'm', format: 'press_note', verifiedContext: ['FATO FORJADO'] });
      expect(response.status).toBe(200); const draft = await response.json() as { draftId: string };
      expect((await send(`/api/drafts/${draft.draftId}/approve`, 'POST', { content: 'Texto revisado.' })).status).toBe(200);
      expect(await (await send(`/api/drafts/${draft.draftId}/validation`)).json()).toMatchObject({ valid: true });
      expect((await send(`/api/incidents/${item.id}`, 'PATCH', { ...input(), version: 0, publicMessage: 'Atualização operacional.' })).status).toBe(200);
      expect((await send(`/api/drafts/${draft.draftId}/approve`, 'POST', { content: 'Texto antigo.' })).status).toBe(409);
      expect(await (await send(`/api/drafts/${draft.draftId}/validation`)).json()).toMatchObject({ valid: false });
      expect(await (await send('/api/mentions/m/draft')).json()).toMatchObject({ draft: { status: 'draft' } });
      expect(sqlite.prepare('SELECT content FROM mention_response_drafts').get()?.content).toBe('Texto revisado.');
    } finally { sqlite.close(); }
  });
});
