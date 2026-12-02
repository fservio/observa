import { describe, expect, it } from 'vitest';
import { testDatabase } from './database';
import { createSession, sessionCookie } from '../src/auth';
import worker from '../src/index';

describe('operational route permissions', () => {
  it('allows director reads but rejects modifications and cross-tenant cases', async () => {
    const { env, sqlite } = testDatabase();
    try {
      env.WEB_ORIGIN = 'https://app.example.test';
      sqlite.exec("UPDATE users SET role = 'director'; INSERT INTO cases (id, tenant_id, title, category, severity) VALUES ('own', 'a', 'Caso A', 'Outros', 'P4'), ('other', 'b', 'Caso B', 'Outros', 'P4');");
      const token = await createSession(env, 'user-a');
      const send = (path: string, method = 'GET', body?: unknown) => worker.fetch(new Request(`https://app.example.test${path}`, { method,
        headers: { Origin: env.WEB_ORIGIN, Cookie: sessionCookie(token, env), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
      expect((await send('/api/cases')).status).toBe(200);
      expect((await send('/api/cases/own')).status).toBe(200);
      expect((await send('/api/cases/other')).status).toBe(404);
      expect((await send('/api/cases/own', 'PATCH', { version: 0, status: 'resolved', note: 'Teste' })).status).toBe(403);
      for (const action of ['review', 'merge', 'split']) {
        expect((await send(`/api/cases/own/${action}`, 'POST', { version: 0, note: 'Teste' })).status).toBe(403);
      }
      expect((await send('/api/operations/recover', 'POST')).status).toBe(403);
      expect((await send('/api/operations/jobs')).status).toBe(200);
      sqlite.exec("UPDATE users SET role = 'operator'");
      const actions = { review: { categoryCode: 'other' }, merge: { targetId: 'own', targetVersion: 0 }, split: { mentionIds: ['m'] } };
      for (const [action, fields] of Object.entries(actions)) {
        expect((await send(`/api/cases/other/${action}`, 'POST', { version: 0, note: 'Teste', ...fields })).status).toBe(404);
      }
      expect((await send('/api/cases/own', 'PATCH', { version: 0, status: 'monitoring', note: 'Apuração iniciada.' })).status).toBe(200);
      expect((await send('/api/cases/own', 'PATCH', { version: 0, status: 'resolved', note: 'Versão antiga.' })).status).toBe(409);
    } finally { sqlite.close(); }
  });
});
