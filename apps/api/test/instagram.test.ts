import { afterEach, expect, it, vi } from 'vitest';
import { collectInstagram, discoverInstagramPosts, extractInstagramPost, instagramUrl } from '../src/collectors/instagram';
import { testDatabase } from './database';
import type { CollectionSource, MonitoringTerm } from '../src/types';
const source = { id: 's', tenant_id: 'a', type: 'instagram', provider: 'scrapfly', name: 'Perfil', base_url: 'https://www.instagram.com/meionorte/', config_json: '{}' } as CollectionSource;
const term = { term: 'sem água', action: 'include', channels_json: '["all"]' } as MonitoringTerm;
const post = (code: string, text: string) => `<script type="application/json">${JSON.stringify({ data: { shortcode: code, edge_media_to_caption: { edges: [{ node: { text } }] }, owner: { username: 'meionorte' }, taken_at_timestamp: 1700000000 } })}</script>`;
const response = (content: string, cost: number | null = 30) => Response.json({ result: { content } }, { headers: cost === null ? {} : { 'X-Scrapfly-Api-Cost': String(cost) } });
afterEach(() => vi.unstubAllGlobals());
it('reuses profile captions only for their verified author and still applies exclusions', async () => {
  const { env, sqlite } = testDatabase();
  try {
    sqlite.exec("INSERT INTO sources (id,tenant_id,type,name) VALUES ('s','a','instagram','Perfil'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES ('r','a','manual')");
    const fetcher = vi.fn(async () => response(post('ABC','sem água no bairro') + post('DEF','sem água futebol'), null));
    vi.stubGlobal('fetch',fetcher);
    const result = await collectInstagram(env,source,[term,{...term,term:'futebol',action:'exclude'}],{apiKey:'test'},'r');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.items.map(i=>i.externalId)).toEqual(['ABC']);
    expect(result.metadata).toMatchObject({extracted:2,filtered:1});
    expect(result.metadata?.warnings).toContain('Custo não informado: novas requisições suspensas.');
  } finally {sqlite.close();}
});
it('does not reuse another profile caption and retains sanitized provider error codes', async () => {
  const { env, sqlite } = testDatabase();
  try {
    sqlite.exec("INSERT INTO sources (id,tenant_id,type,name) VALUES ('s','a','instagram','Perfil'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES ('r','a','manual')");
    const fetcher=vi.fn().mockResolvedValueOnce(response(post('ABC','sem água').replace('meionorte','another')))
      .mockResolvedValueOnce(Response.json({result:{error:{code:'ERR::THROTTLE::CONCURRENCY_LIMIT',message:'secret-fixture'}}},{status:429}));
    vi.stubGlobal('fetch',fetcher);
    const result=await collectInstagram(env,source,[term],{apiKey:'secret-fixture'},'r');
    expect(result.items).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const usage=JSON.stringify(sqlite.prepare('SELECT metadata_json FROM collection_usage').all());
    expect(usage).toContain('ERR::THROTTLE::CONCURRENCY_LIMIT');
    expect(usage).not.toContain('secret-fixture');
    expect(sqlite.prepare('SELECT last_error FROM instagram_backlog').get()).toMatchObject({last_error:'Scrapfly HTTP 429 (ERR::THROTTLE::CONCURRENCY_LIMIT): leitura não concluída.'});
  } finally {sqlite.close();}
});
it('reports an exhausted provider quota explicitly and releases the source lock', async () => {
  const { env, sqlite } = testDatabase();
  try {
    sqlite.exec("INSERT INTO sources (id,tenant_id,type,name) VALUES ('s','a','instagram','Perfil'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES ('r','a','manual')");
    const fetcher = vi.fn(async () => Response.json({ error: { code: 'ERR::SCRAPE::QUOTA_LIMIT_REACHED' } }, { status: 429, headers: { 'X-Scrapfly-Api-Cost': '0' } }));
    vi.stubGlobal('fetch', fetcher);
    await expect(collectInstagram(env, source, [term], { apiKey: 'test' }, 'r')).rejects.toThrow('Cota de créditos Scrapfly esgotada');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare('SELECT COUNT(*) n FROM instagram_collection_locks').get()).toMatchObject({ n: 0 });
  } finally { sqlite.close(); }
});
it('recognizes plural reels and current embedded profile media without treating bare codes as posts', () => {
  const html = `<script type="application/json">${JSON.stringify({ require: [['RelayPrefetchedStreamCache', [], {}, [{ data: { edges: [
    { node: { code: 'DdKaCf5hRdB', caption: { text: 'Relato sem água' }, user: { username: 'thiagopiracuruca' } } },
    { node: { code: 'pt_BR' } }, { node: { shortcode: 'navigation', tab: 'reels' } },
  ] } }]]] })}</script>`;
  const canonical = 'https://www.instagram.com/p/DdKaCf5hRdB/';
  expect(instagramUrl('https://www.instagram.com/reels/DdKaCf5hRdB/?igsh=tracking')).toBe(canonical);
  expect(discoverInstagramPosts(html + '<a href="/reels/DdKaCf5hRdB/">Reel</a>')).toEqual([canonical]);
  expect(extractInstagramPost(html, 'https://www.instagram.com/reels/DdKaCf5hRdB/')).toEqual({ content: 'Relato sem água', authorHandle: 'thiagopiracuruca', publishedAt: undefined });
  expect(instagramUrl('https://www.instagram.com/reels/')).toBeNull();
  expect(instagramUrl('https://evil.example/reels/DdKaCf5hRdB/')).toBeNull();
  expect(instagramUrl('https://www.instagram.com/accounts/login/')).toBeNull();
});
it('collects a direct plural Reel and distinguishes a readable caption excluded by terms', async () => {
  const { env, sqlite } = testDatabase();
  try {
    sqlite.exec("INSERT INTO sources (id,tenant_id,type,name) VALUES ('s','a','instagram','Perfil'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES ('r','a','manual')");
    const payload = `<script type="application/json">${JSON.stringify({ items: [{ code: 'DdKaCf5hRdB', caption: { text: 'Quem vai pagar essa conta?' }, user: { username: 'thiagopiracuruca' }, taken_at: 1700000000 }] })}</script>`;
    vi.stubGlobal('fetch', vi.fn(async () => response(payload)));
    const direct = { ...source, base_url: 'https://www.instagram.com/reels/DdKaCf5hRdB/' };
    const filtered = await collectInstagram(env, direct, [term], { apiKey: 'test' }, 'r');
    expect(filtered.requestCount).toBe(1);
    expect(filtered.items).toHaveLength(0);
    expect(filtered.metadata).toMatchObject({ extracted: 1, failed: 0, filtered: 1, filteredExternalIds: ['DdKaCf5hRdB'] });
    const accepted = await collectInstagram(env, direct, [{ ...term, term: 'conta' }], { apiKey: 'test' }, 'r');
    expect(accepted.items[0]).toMatchObject({ externalId: 'DdKaCf5hRdB', authorHandle: 'thiagopiracuruca', publishedAt: '2023-11-14T22:13:20.000Z' });
    const excluded = await collectInstagram(env, direct, [{ ...term, term: 'conta' }, { ...term, term: 'pagar', action: 'exclude' }], { apiKey: 'test' }, 'r');
    expect(excluded.items).toHaveLength(0);
  } finally { sqlite.close(); }
});
it('limits post requests and reports partial failures without losing successful captions', async () => {
  const { env, sqlite } = testDatabase();
  try {
    sqlite.exec("INSERT INTO sources (id,tenant_id,type,name) VALUES ('s','a','instagram','Perfil'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES ('r','a','manual')");
    vi.stubGlobal('fetch', vi.fn(async (u: URL) => {
      const code = u.searchParams.get('url')!.match(/\/p\/(\w+)\//u)?.[1];
      if (!code) return response(Array.from({ length: 8 }, (_, i) => `<a href="/p/P${i}/">post</a>`).join(''));
      return response(code === 'P0' ? '<html>Login</html>' : post(code, 'sem água'));
    }));
    const r = await collectInstagram(env, source, [term], { apiKey: 'test' }, 'r');
    expect(r.requestCount).toBe(6); expect(r.items).toHaveLength(4);
    expect(r.metadata).toMatchObject({ failed: 1, discovered: 8 });
    expect(r.metadata?.warnings).toContain('Limite de 5 publicações atingido; cobertura parcial do perfil.');
  } finally { sqlite.close(); }
});
it('discovers distinct posts and reels without accepting external hosts or profile metadata', () => {
  expect(discoverInstagramPosts('<a href="/p/ABC/">x</a><a href="/reel/ABC/?x=1">x</a><a href="https://evil.com/p/DDD/">x</a>' + post('DEF', 'Teste'))).toEqual(['https://www.instagram.com/p/ABC/', 'https://www.instagram.com/p/DEF/']);
  expect(instagramUrl('https://instagram.com.evil.com/p/ABC/')).toBeNull();
  expect(extractInstagramPost(post('OTHER', 'sem água'), 'https://www.instagram.com/p/ABC/')).toBeNull();
  expect(extractInstagramPost('<meta property="og:description" content="sem água na biografia">', 'https://www.instagram.com/p/ABC/')).toBeNull();
  expect(extractInstagramPost(post('ABC', 'sem água'), 'https://www.instagram.com/p/ABC/')).toMatchObject({ content: 'sem água', authorHandle: 'meionorte', publishedAt: '2023-11-14T22:13:20.000Z' });
});
it('reads individual captions, filters terms and records every paid request without secrets', async () => {
  const { env, sqlite } = testDatabase();
  try {
    sqlite.exec("INSERT INTO sources (id,tenant_id,type,name) VALUES ('s','a','instagram','Perfil'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES ('r','a','manual')");
    vi.stubGlobal('fetch', vi.fn(async (u: URL) => {
      const target = u.searchParams.get('url')!;
      return response(target.includes('/p/ABC/') ? post('ABC', 'Moradores sem água') : target.includes('/p/DEF/') ? post('DEF', 'Futebol hoje') : '<a href="/p/ABC/">a</a><a href="/reel/DEF/">b</a>');
    }));
    const r = await collectInstagram(env, source, [term], { apiKey: 'secret-fixture' }, 'r');
    expect(r.items).toHaveLength(1); expect(r.items[0]?.externalId).toBe('ABC');
    expect(r.metadata).toMatchObject({ extracted: 2, filtered: 1, usageRecorded: true });
    expect(r.providerCredits).toBe(90);
    expect(JSON.stringify(sqlite.prepare('SELECT * FROM collection_usage').all())).not.toContain('secret-fixture');
    vi.stubGlobal('fetch', vi.fn(async () => response('<html>Login</html>')));
    const recovered = await collectInstagram(env, source, [term], { apiKey: 'test' }, 'r');
    expect(recovered.items[0]?.externalId).toBe('ABC');
    expect(recovered.requestCount).toBe(1);
    sqlite.exec('DELETE FROM instagram_backlog');
    await expect(collectInstagram(env, source, [term], { apiKey: 'test' }, 'r')).rejects.toThrow('Nenhuma publicação individual');
    vi.stubGlobal('fetch', vi.fn(async () => response('<a href="/p/ABC/">a</a>', null)));
    const stopped = await collectInstagram(env, source, [term], { apiKey: 'test' }, 'r');
    expect(stopped.requestCount).toBe(1); expect(stopped.metadata?.warnings).toContain('Custo não informado: novas requisições suspensas.');
  } finally { sqlite.close(); }
});
it('drains saved links across cycles and never rereads unchanged filtered captions', async () => {
  const { env, sqlite } = testDatabase();
  try {
    sqlite.exec("INSERT INTO sources (id,tenant_id,type,name) VALUES ('s','a','instagram','Perfil'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES ('r','a','manual')");
    let showLinks = true;
    const fetcher = vi.fn(async (u: URL) => {
      const code = u.searchParams.get('url')!.match(/\/p\/(\w+)\//u)?.[1];
      return response(code ? post(code, 'Futebol hoje') : showLinks ? Array.from({ length: 8 }, (_, i) => `<a href="/p/P${i}/">post</a>`).join('') : '<html>Login</html>');
    });
    vi.stubGlobal('fetch', fetcher);
    const first = await collectInstagram(env, source, [term], { apiKey: 'test' }, 'r');
    expect(first.requestCount).toBe(6);
    expect(first.items).toHaveLength(0);
    showLinks = false;
    const second = await collectInstagram(env, source, [term], { apiKey: 'test' }, 'r');
    expect(second.requestCount).toBe(4);
    expect(second.items).toHaveLength(0);
    showLinks = true;
    const third = await collectInstagram(env, source, [term], { apiKey: 'test' }, 'r');
    expect(third.requestCount).toBe(1);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM instagram_backlog WHERE state='filtered' AND item_json IS NULL").get()).toMatchObject({ n: 8 });
    fetcher.mockClear();
    await expect(collectInstagram(env, source, [], { apiKey: 'test' }, 'r')).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  } finally { sqlite.close(); }
});

it('normalizes author-prefixed permalinks and skips links explicitly owned by another profile',()=>{
  const html='<a href="/thiagopiracuruca/reel/DdKaCf5hRdB/?igsh=abc"></a><a href="/other/p/OTHER/"></a>';
  expect(discoverInstagramPosts(html,'thiagopiracuruca')).toEqual(['https://www.instagram.com/p/DdKaCf5hRdB/']);
  expect(instagramUrl('https://example.test/profile/reels/ID/')).toBeNull();
});
