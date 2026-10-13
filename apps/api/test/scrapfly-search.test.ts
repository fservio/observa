import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectScrapflySearch, publicResultUrl, searchConfig } from '../src/collectors/scrapfly-search';
import { testDatabase } from './database';
import { collectSource } from '../src/collectors';
import { encryptCredentials } from '../src/credentials';
import type { CollectionSource, MonitoringTerm } from '../src/types';

const source: CollectionSource = { id: 's', tenant_id: 'a', name: 'Busca', type: 'website', provider: 'scrapfly', base_url: null, municipality: null, territory: null,
  config_json: JSON.stringify({ mode: 'google_search', maxTermsPerRun: 1, maxArticlesPerRun: 3 }) };
const term = { id: 'term', term: 'Observa', action: 'include', match_type: 'phrase', channels_json: '["google"]', priority: 'critical', municipality: null, territory: null } as MonitoringTerm;
function fixture() {
  const db = testDatabase();
  db.sqlite.exec("INSERT INTO sources (id, tenant_id, type, provider, name) VALUES ('s', 'a', 'website', 'scrapfly', 'Busca'); INSERT INTO collection_runs (id, tenant_id, trigger_type, status) VALUES ('run', 'a', 'manual', 'running');");
  return db;
}
function result(data: unknown, cost: number | null = 5) {
  return Response.json({ result: { extracted_data: { data } } }, { headers: cost === null ? {} : { 'X-Scrapfly-Api-Cost': String(cost) } });
}
afterEach(() => vi.unstubAllGlobals());
describe('Google via Scrapfly pilot', () => {
  it('routes the source, queues classification and avoids double-accounting usage across repeated runs', async () => {
    const { env, sqlite } = fixture();
    try {
      const encrypted = await encryptCredentials(env, 'a', 's', { apiKey: 'test' });
      sqlite.prepare('UPDATE sources SET config_json = ? WHERE id = ?').run(source.config_json, 's');
      sqlite.prepare(`INSERT INTO integration_credentials (id, tenant_id, source_id, provider, label, ciphertext, initialization_vector, created_by)
        VALUES ('cred', 'a', 's', 'scrapfly', 'Test', ?, ?, 'user-a')`).run(encrypted.ciphertext, encrypted.initializationVector);
      sqlite.exec(`INSERT INTO monitoring_terms (id, tenant_id, term, action, match_type, channels_json) VALUES ('t', 'a', 'Observa', 'include', 'phrase', '["google"]')`);
      vi.stubGlobal('fetch', vi.fn(async (input: URL) => input.searchParams.get('extraction_model') === 'search_engine_results'
        ? result({ results: [{ url: 'https://portal.example.com/news', title: 'Observa' }] }, 5)
        : result({ article_body: 'Observa: moradores relatam falta de água.' }, 9)));
      const first = await collectSource(env, 'a', 's', 'run');
      expect(first.created).toBe(1);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM work_jobs').get()?.n).toBe(1);
      expect(sqlite.prepare('SELECT SUM(request_count) AS requests, SUM(provider_credits) AS credits, SUM(items_created) AS created FROM collection_usage').get()).toMatchObject({ requests: 2, credits: 14, created: 1 });
      const second = await collectSource(env, 'a', 's', 'run'); expect(second.created).toBe(0);
      expect(sqlite.prepare('SELECT SUM(request_count) AS requests, SUM(provider_credits) AS credits FROM collection_usage').get()).toMatchObject({ requests: 3, credits: 19 });
    } finally { sqlite.close(); }
  });
  it('uses documented results/article schemas, deduplicates links and only persists article bodies', async () => {
    const { env, sqlite } = fixture();
    try {
      const requests: URL[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: URL) => {
        requests.push(input);
        if (input.searchParams.get('extraction_model') === 'search_engine_results') {
          expect(new URL(input.searchParams.get('url')!).searchParams.get('q')).toContain('"Observa"');
          return result({ results: [{ title: 'Relato', url: 'https://portal.example.com/noticia?utm_source=google', snippet: 'Observa' },
            { title: 'Duplicada', url: 'https://portal.example.com/noticia' }, { url: 'http://127.0.0.1/private' }], ads: [{ url: 'https://ads.example.com/' }] });
        }
        return result({ headline: 'Observa: relato de moradores', article_body: 'Moradores reclamam da falta de água atendida pela Observa.', date_published: '2026-09-08' }, 9);
      }));
      const r = await collectScrapflySearch(env, source, [term], { apiKey: 'secret-test' }, 'run');
      expect(requests).toHaveLength(2); expect(r.items).toHaveLength(1); expect(r.providerCredits).toBe(14);
      expect(r.items[0]).toMatchObject({ channel: 'google', externalId: 'https://portal.example.com/noticia' });
      expect(r.items[0].publishedAt).toBeUndefined();
      expect(sqlite.prepare('SELECT SUM(provider_credits) AS credits, SUM(request_count) AS requests FROM collection_usage').get()).toMatchObject({ credits: 14, requests: 2 });
      expect(JSON.stringify(sqlite.prepare('SELECT * FROM collection_usage').all())).not.toContain('secret-test');
    } finally { sqlite.close(); }
  });
  it('honors exclusions, channel selection, known URLs and request limits', async () => {
    const { env, sqlite } = fixture();
    try {
      sqlite.exec("INSERT INTO mentions (id, tenant_id, content, content_hash, channel, canonical_url) VALUES ('m', 'a', 'Known', 'known', 'web', 'https://portal.example.com/known')");
      const fetchMock = vi.fn(async (input: URL) => input.searchParams.get('extraction_model') === 'search_engine_results'
        ? result({ results: [{ url: 'https://portal.example.com/known' }, { url: 'https://portal.example.com/excluded', snippet: 'promoção' }, { url: 'https://portal.example.com/new', title: 'Observa' }] })
        : result({ article_body: 'Observa: notícia confirmada no portal.' }));
      vi.stubGlobal('fetch', fetchMock);
      const terms = [term, { ...term, id: 'ex', term: 'promoção', action: 'exclude' as const }, { ...term, term: 'Instagram only', channels_json: '["instagram"]' }];
      const r = await collectScrapflySearch(env, source, terms, { apiKey: 'test' }, 'run');
      expect(fetchMock).toHaveBeenCalledTimes(2); expect(r.items).toHaveLength(1); expect(r.metadata?.skippedKnown).toBe(1);
      const limited = { ...source, config_json: JSON.stringify({ mode: 'google_search', maxRequestsPerRun: 1 }) };
      const bounded = await collectScrapflySearch(env, limited, [term], { apiKey: 'test' }, 'run');
      expect(bounded.requestCount).toBe(1); expect(bounded.items).toHaveLength(0);
      await expect(collectScrapflySearch(env, source, [{ ...term, channels_json: '["instagram"]' }], { apiKey: 'test' }, 'run')).rejects.toThrow('termo ativo');
    } finally { sqlite.close(); }
  });
  it('accounts failed calls and stops when cost is unavailable or reaches the threshold', async () => {
    const { env, sqlite } = fixture();
    try {
      const mock = vi.fn(async () => Response.json({ error: 'provider error containing secret-test' }, { status: 429, headers: { 'X-Scrapfly-Api-Cost': '3' } }));
      vi.stubGlobal('fetch', mock);
      await expect(collectScrapflySearch(env, source, [term], { apiKey: 'secret-test' }, 'run')).rejects.toThrow('HTTP 429');
      expect(sqlite.prepare('SELECT SUM(provider_credits) AS credits FROM collection_usage').get()?.credits).toBe(3);
      mock.mockImplementation(async () => result({ results: [{ url: 'https://portal.example.com/new' }] }, null));
      const unknown = await collectScrapflySearch(env, source, [term], { apiKey: 'test' }, 'run');
      expect(unknown.requestCount).toBe(1); expect(unknown.metadata?.unknownCosts).toBe(1);
      expect(unknown.metadata?.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Custo ausente')]));
      mock.mockImplementation(async () => result({ results: [{ url: 'https://portal.example.com/new' }] }, 220));
      const capped = await collectScrapflySearch(env, source, [term], { apiKey: 'test' }, 'run');
      expect(capped.requestCount).toBe(1); expect(capped.providerCredits).toBe(220);
      expect(capped.metadata?.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Limiar')]));
    } finally { sqlite.close(); }
  });
  it('rejects malformed extraction, private URLs and invalid configuration without fabricating results', async () => {
    const { env, sqlite } = fixture();
    try {
      vi.stubGlobal('fetch', vi.fn(async () => result({ ads: [] })));
      await expect(collectScrapflySearch(env, source, [term], { apiKey: 'test' }, 'run')).rejects.toThrow('Formato');
      for (const url of ['javascript:alert(1)', 'http://localhost/a', 'http://2130706433/', 'http://[::1]/', 'https://user:pass@portal.com/', 'https://google.com/search', 'https://host.internal/']) expect(publicResultUrl(url)).toBeNull();
      expect(() => searchConfig({ maxTermsPerRun: 'bad' })).toThrow();
      expect(() => searchConfig({ maxRequestsPerRun: 9 })).toThrow();
    } finally { sqlite.close(); }
  });
});
