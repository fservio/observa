import { afterEach, expect, it, vi } from 'vitest';
import { testDatabase } from './database';
import { collectOpenAISearch, instagramSearchProfiles, openaiSearchConfig, searchReferences } from '../src/collectors/openai-search';
import { collectSource } from '../src/collectors';
import { saveAISettings } from '../src/ai-settings';
import { listWebDiscoveries, reviewWebDiscovery } from '../src/web-discoveries';
import { getCollectionUsageSummary } from '../src/data';
import worker from '../src/index';
import { createSession } from '../src/auth';
import { encryptCredentials } from '../src/credentials';
import type { AuthUser, CollectionSource, MonitoringTerm } from '../src/types';
const source = { id: 's', tenant_id: 'a', provider: 'openai', type: 'website', name: 'Busca', config_json: '{}' } as CollectionSource;
const term = { id: 't', term: 'sem água', action: 'include', match_type: 'contains', channels_json: '["all"]', status: 'active', priority: 'high' } as MonitoringTerm;
const user = { id: 'user-a', tenantId: 'a', role: 'tenant_admin' } as AuthUser;
const output = [
  { type: 'web_search_call', status: 'completed', action: { type: 'search', sources: [{ url: 'https://portal.example/noticia?utm_source=x', title: 'Sem água' }] } },
  { type: 'message', content: [{ type: 'output_text', text: 'Resumo inventado https://inventado.example/noticia', annotations: [{ type: 'url_citation', url: 'https://portal.example/noticia', title: 'Duplicada' }] }] },
];
function fixture() {
  const db = testDatabase();
  db.env.OPENAI_API_KEY = 'test-secret';
  db.sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name) VALUES('s','a','website','openai','Busca'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES('r','a','manual'); INSERT INTO monitoring_terms(id,tenant_id,term,channels_json) VALUES('t','a','sem água','[\"all\"]');");
  return db;
}
function result(status = 'completed', outputs: unknown = output) { return Response.json({ status, id: 'resp_fixture', output: outputs, usage: { input_tokens: 100, output_tokens: 20 } }); }
afterEach(() => vi.unstubAllGlobals());
it('discovers Instagram citations, reads only originals, preserves the channel and isolates pending failures', async () => {
  const {env,sqlite}=fixture();
  try {
    const config={target:'instagram',automatic:true,scrapflySourceId:'reader',dailyRequests:1};
    sqlite.prepare('UPDATE sources SET config_json=? WHERE id=?').run(JSON.stringify(config),'s');
    sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name) VALUES('reader','a','instagram','scrapfly','Reader');");
    const encrypted=await encryptCredentials(env,'a','reader',{apiKey:'scrapfly-test'});
    sqlite.prepare("INSERT INTO integration_credentials(id,tenant_id,source_id,provider,label,ciphertext,initialization_vector,status,created_by) VALUES('cred','a','reader','scrapfly','Test',?,?,'configured','user-a')").run(encrypted.ciphertext,encrypted.initializationVector);
    const urls=['https://www.instagram.com/reel/GOOD/','https://www.instagram.com/p/AMBIG/','https://www.instagram.com/p/OTHER/','https://www.instagram.com/p/OLD/'];
    let searches=0, reads=0;
    vi.stubGlobal('fetch',vi.fn(async (url:string|URL,init:RequestInit)=>{
      if(String(url).includes('api.openai.com')) {
        searches++;const body=JSON.parse(init.body as string);
        expect(body.tools[0].filters).toEqual({allowed_domains:['instagram.com']});
        expect(body.input).not.toContain('scrapfly-test');
        return result('completed',[{type:'web_search_call',status:'completed',action:{sources:[...urls.map(url=>({url})),{url:'https://www.instagram.com/someprofile/'},{url:'https://evil.example/p/OTHER/'}]}},{type:'message',content:[{text:'https://www.instagram.com/p/FABRICATED/'}]}]);
      }
      reads++;const target=new URL(String(url)).searchParams.get('url')!;const code=target.split('/')[4];
      const text=code==='GOOD'?'Moradores sem água em Teresina':code==='AMBIG'?'Moradores sem água em outra cidade':code==='OLD'?'sem água no Piauí':'Futebol no Piauí';
      return Response.json({result:{content:`<script type="application/json">${JSON.stringify({code,caption:{text},user:{username:'public_profile'},taken_at:code==='OLD'?1700000000:Math.floor(Date.now()/1000)-3600})}</script>`}},{headers:{'X-Scrapfly-Api-Cost':'6'}});
    }));
    expect(await collectSource(env,'a','s','r')).toMatchObject({created:1,found:1,pending:0});
    const mention=sqlite.prepare('SELECT channel,author_handle,canonical_url,content FROM mentions').get();
    expect(mention).toMatchObject({channel:'instagram',author_handle:'public_profile',canonical_url:'https://www.instagram.com/p/GOOD/',content:'Moradores sem água em Teresina'});
    expect(sqlite.prepare("SELECT state FROM instagram_backlog WHERE external_id='AMBIG'").get()).toMatchObject({state:'failed'});
    expect(sqlite.prepare("SELECT COUNT(*) n FROM instagram_backlog WHERE state='filtered'").get()).toMatchObject({n:2});
    expect((await listWebDiscoveries(env,'a')).length).toBe(1);
    await expect(reviewWebDiscovery(env,user,(await listWebDiscoveries(env,'a'))[0]!.id as string,{action:'accept'})).rejects.toThrow('legenda original');
    await collectSource(env,'a','s','r');
    expect(searches).toBe(1);expect(reads).toBe(4);
  } finally {sqlite.close();}
});
it('normalizes Instagram publication citations without allowing profiles or unrelated domains',()=>{
  const refs=searchReferences([{type:'web_search_call',status:'completed',action:{sources:[{url:'https://www.instagram.com/reels/ABC/?utm_source=x'},{url:'https://www.instagram.com/p/ABC/'},{url:'https://instagram.com.evil.example/p/ABC/'},{url:'https://www.instagram.com/profile/'}]}}],'instagram');
  expect([...refs.keys()]).toEqual(['https://www.instagram.com/p/ABC/']);
  expect(()=>openaiSearchConfig({target:'instagram',automatic:false})).toThrow();
});
it('exposes the CMS source and discovery routes with authentication and validates source settings', async () => {
  const { env, sqlite } = fixture();
  try {
    env.WEB_ORIGIN = 'http://localhost';
    const token = await createSession(env, 'user-a');
    const call = (path: string, body?: unknown, cookie = token) => worker.fetch(new Request(`http://localhost${path}`, {
      method: body ? 'POST' : 'GET', headers: { Origin: env.WEB_ORIGIN, Cookie: `observa_session=${cookie}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    }), env);
    expect((await call('/api/web-discoveries', undefined, 'invalid')).status).toBe(401);
    expect((await call('/api/web-discoveries')).status).toBe(200);
    expect((await call('/api/sources', { type: 'website', provider: 'openai', name: 'Busca nova', config: { dailyRequests: 13 } })).status).toBe(400);
    const created = await call('/api/sources', { type: 'website', provider: 'openai', name: 'Busca nova', config: { dailyRequests: 3 } });
    expect(created.status).toBe(201);
    const data = await created.json() as { id: string };
    expect(sqlite.prepare('SELECT config_json FROM sources WHERE id = ?').get(data.id)?.config_json).toContain('openai_search');
    expect((await call(`/api/sources/${data.id}/credentials`, { credentials: { apiKey: 'test' } })).status).toBe(400);
    sqlite.exec("UPDATE users SET role = 'director' WHERE id = 'user-a'");
    expect((await call('/api/sources', { type: 'website', provider: 'openai', name: 'Proibido' })).status).toBe(403);
  } finally { sqlite.close(); }
});
it('uses source citations only and rejects unsafe links and malformed limits', () => {
  expect([...searchReferences(output).keys()]).toEqual(['https://portal.example/noticia']);
  expect(searchReferences([{ type: 'web_search_call', status: 'completed', action: { sources: [{ url: 'http://127.0.0.1/secrets' }, { url: 'javascript:alert(1)' }] } }]).size).toBe(0);
  expect(() => openaiSearchConfig({ dailyRequests: 13 })).toThrow();
  expect(() => openaiSearchConfig({ maxCandidates: '10' })).toThrow();
});
it('uses the tenant vault, persists candidates outside BI and avoids double usage and duplicate discoveries', async () => {
  const { env, sqlite } = fixture();
  try {
    await saveAISettings(env, 'a', 'user-a', { model: 'gpt-6.1-terra', apiKey: 'tenant-key', enabled: true });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.openai.com/v1/responses');
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tenant-key');
      expect(JSON.parse(init.body as string)).toMatchObject({ store: false, max_tool_calls: 2, max_output_tokens: 2000, include: ['web_search_call.action.sources'] });
      return result();
    }));
    expect(await collectSource(env, 'a', 's', 'r')).toMatchObject({ created: 0, found: 0 });
    await collectSource(env, 'a', 's', 'r');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM web_discoveries').get()?.n).toBe(1);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM mentions').get()?.n).toBe(0);
    expect((await getCollectionUsageSummary(env, 'a', '30')).openai).toMatchObject({ requests: 2, inputTokens: 200, outputTokens: 40, toolCalls: 2 });
    expect(JSON.stringify(sqlite.prepare('SELECT * FROM collection_usage').all())).not.toContain('tenant-key');
    expect(await listWebDiscoveries(env, 'b')).toEqual([]);
  } finally { sqlite.close(); }
});
it('reserves a daily cap across concurrent attempts and counts failures without leaking secrets', async () => {
  const { env, sqlite } = fixture();
  try {
    const limited = { ...source, config_json: '{"dailyRequests":1}' };
    vi.stubGlobal('fetch', vi.fn(async () => result()));
    const results = await Promise.all([collectOpenAISearch(env, limited, [term], 'r'), collectOpenAISearch(env, limited, [term], 'r')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(results.some(r => r.requestCount === 0)).toBe(true);
    sqlite.exec("UPDATE collection_usage SET created_at = datetime('now','-1 day')");
    vi.stubGlobal('fetch', vi.fn(async () => new Response('test-secret', { status: 401 })));
    await expect(collectOpenAISearch(env, limited, [term], 'r')).rejects.toThrow('HTTP 401');
    expect((await collectOpenAISearch(env, limited, [term], 'r')).requestCount).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sqlite.prepare('SELECT * FROM collection_usage').all())).not.toContain('test-secret');
  } finally { sqlite.close(); }
});
it('rejects incomplete searches, missing credentials and disabled AI; rotates applicable terms', async () => {
  const { env, sqlite } = fixture();
  try {
    const queries: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { queries.push(JSON.parse(init.body as string).input); return result(); }));
    const oneTerm = { ...source, config_json: '{"maxTermsPerRun":1,"dailyRequests":6}' };
    const terms = [term, { ...term, term: 'vazamento' }, { ...term, term: 'instagram-only', channels_json: '["instagram"]' }];
    await collectOpenAISearch(env, oneTerm, terms, 'r'); await collectOpenAISearch(env, oneTerm, terms, 'r');
    expect(queries[0]).not.toBe(queries[1]); expect(queries.join('')).not.toContain('instagram-only');
    vi.stubGlobal('fetch', vi.fn(async () => result('incomplete')));
    await expect(collectOpenAISearch(env, oneTerm, terms, 'r')).rejects.toThrow('incompleta');
    delete env.OPENAI_API_KEY;
    await expect(collectOpenAISearch(env, source, terms, 'r')).rejects.toThrow('Configure a chave');
    await saveAISettings(env, 'a', 'user-a', { model: 'gpt-6.1-terra', enabled: false, apiKey: 'test' });
    await expect(collectOpenAISearch(env, source, terms, 'r')).rejects.toThrow('desativada');
  } finally { sqlite.close(); }
});
it('requires human confirmation and content roles, then atomically queues classification and audits without inventing dates', async () => {
  const { env, sqlite } = fixture();
  try {
    vi.stubGlobal('fetch', vi.fn(async () => result()));
    await collectSource(env, 'a', 's', 'r');
    const id = (sqlite.prepare('SELECT id FROM web_discoveries').get()?.id as string);
    const body = { action: 'accept', title: 'Relato confirmado', content: 'Moradores relatam que estão sem água no bairro.', confirmed: true };
    await expect(reviewWebDiscovery(env, { ...user, tenantId: 'b' }, id, body)).rejects.toThrow('não encontrada');
    for (const role of ['technician', 'director'] as const) await expect(reviewWebDiscovery(env, { ...user, role }, id, body)).rejects.toThrow();
    await expect(reviewWebDiscovery(env, user, id, { ...body, confirmed: false })).rejects.toThrow();
    await expect(reviewWebDiscovery(env, user, id, { ...body, content: 'Um campeonato de futebol acontece hoje.' })).rejects.toThrow('não corresponde');
    await reviewWebDiscovery(env, user, id, body);
    expect(sqlite.prepare('SELECT status FROM web_discoveries').get()?.status).toBe('accepted');
    expect(sqlite.prepare('SELECT content, published_at, municipality FROM mentions').get()).toMatchObject({ content: body.content, published_at: null, municipality: null });
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM work_jobs').get()?.n).toBe(1);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()?.n).toBe(1);
    await expect(reviewWebDiscovery(env, user, id, body)).rejects.toThrow('já foi revisada');
  } finally { sqlite.close(); }
});
it('dismisses without producing mentions and links an already collected URL instead of duplicating it', async () => {
  const { env, sqlite } = fixture();
  try {
    vi.stubGlobal('fetch', vi.fn(async () => result()));
    await collectSource(env, 'a', 's', 'r');
    const id = (sqlite.prepare('SELECT id FROM web_discoveries').get()?.id as string);
    sqlite.exec("INSERT INTO mentions(id,tenant_id,canonical_url,content,content_hash,channel) VALUES('known','a','https://portal.example/noticia','sem água','hash','rss')");
    await reviewWebDiscovery(env, user, id, { action: 'accept', title: 'Sem água', content: 'Moradores relatam que estão sem água no bairro.', confirmed: true });
    expect(sqlite.prepare('SELECT mention_id FROM web_discoveries').get()?.mention_id).toBe('known');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM mentions').get()?.n).toBe(1);
    sqlite.exec("INSERT INTO web_discoveries(id,tenant_id,source_id,run_id,canonical_url,title,query_terms_json) VALUES('other','a','s','r','https://portal.example/other','Outro','[]')");
    await reviewWebDiscovery(env, user, 'other', { action: 'dismiss' });
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM mentions').get()?.n).toBe(1);
    expect((await listWebDiscoveries(env, 'a', 'dismissed')).length).toBe(1);
  } finally { sqlite.close(); }
});

it('rotates discovery across the whole tenant fleet, including failing profiles beyond the first thirty', async()=>{
  const {env,sqlite}=fixture();
  try {
    const insert=sqlite.prepare("INSERT INTO sources(id,tenant_id,type,provider,name,base_url,status) VALUES(?,?,'instagram','scrapfly','Perfil',?,?)");
    for(let n=0;n<38;n++) insert.run("profile_"+n,"a","https://www.instagram.com/perfil"+n+"/",n===35?"error":"active");
    insert.run("other","b","https://www.instagram.com/foreign/","error");
    insert.run("paused","a","https://www.instagram.com/paused/","paused");
    const covered=new Set<string>();
    for(let i=0;i<7;i++){
      const profiles=await instagramSearchProfiles(env,'a','s');
      expect(profiles).toHaveLength(6);
      if(i===0) expect(profiles).toContain("perfil35");
      for(const profile of profiles) covered.add(profile);
      sqlite.prepare("INSERT INTO collection_usage(id,tenant_id,source_id,run_id,provider,request_count,metadata_json) VALUES(?,'a','s','r','openai',1,?)")
        .run("batch_"+i,JSON.stringify({profiles}));
    }
    expect(covered.size).toBe(38);
    expect(covered.has("foreign")||covered.has("paused")).toBe(false);
  } finally {sqlite.close();}
});
