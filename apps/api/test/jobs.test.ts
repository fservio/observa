import { afterEach, describe, expect, it, vi } from "vitest";
import { testDatabase } from "./database";
import { createCollectionRun, dispatchJobs, executeJob, recoverClassificationJobs, retryJob } from "../src/jobs";
import type { CollectionMessage, Env } from "../src/types";
import { encryptCredentials } from '../src/credentials';

afterEach(() => vi.unstubAllGlobals());
function queue(env: Env, fail = false) {
  const sent: CollectionMessage[] = [];
  const send = vi.fn(async (message: CollectionMessage) => { if (fail) throw new Error("Queue unavailable"); sent.push(message); });
  env.COLLECTION_QUEUE = { send } as unknown as Env['COLLECTION_QUEUE'];
  return { sent, send };
}
describe("durable collection jobs", () => {
  it('resumes a portal backlog in bounded chunks without repeating discovery or losing counts', async()=>{
    const {env,sqlite}=testDatabase();try{
      sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name,base_url) VALUES('web','a','news_portal','direct','Portal','https://portal.example/'); INSERT INTO monitoring_terms(id,tenant_id,term,action,channels_json) VALUES('t','a','sem água','include','[\"web\"]');");
      const q=queue(env);await createCollectionRun(env,'a','user-a','manual','web');
      const homepage=Array.from({length:20},(_,i)=>`<a href='/noticia/${i}'>Moradores relatam problemas de abastecimento número ${i}</a>`).join('');
      const fetcher=vi.fn(async(u:string)=>new Response(u==='https://portal.example/'?homepage:'<h1>Abastecimento</h1><div class="entry-content no-share">'+('Bairro sem &#225;gua desde ontem. '.repeat(8))+'</div>'));
      vi.stubGlobal('fetch',fetcher);
      await executeJob(env,q.sent[0]);
      expect(sqlite.prepare("SELECT state,created,attempts FROM work_jobs WHERE kind='collect_source'").get()).toMatchObject({state:'pending',created:15,attempts:0});
      await dispatchJobs(env,'a');await executeJob(env,q.sent[1]);
      expect(fetcher.mock.calls.filter(([u])=>u==='https://portal.example/')).toHaveLength(1);
      expect(sqlite.prepare("SELECT state,found,created FROM work_jobs WHERE kind='collect_source'").get()).toMatchObject({state:'completed',found:20,created:20});
      expect(sqlite.prepare('SELECT sources_processed,mentions_created,status FROM collection_runs').get()).toMatchObject({sources_processed:1,mentions_created:20,status:'completed'});
      expect(sqlite.prepare("SELECT COUNT(*) n FROM web_backlog WHERE state='pending'").get()).toMatchObject({n:0});
    }finally{sqlite.close();}
  });
  it('does not retry an exhausted Scrapfly quota and exposes the reason on the source', async () => {
    const { env, sqlite } = testDatabase();
    try {
      env.CREDENTIALS_ENCRYPTION_KEY = btoa('x'.repeat(32));
      const c = await encryptCredentials(env, 'a', 'ig', { apiKey: 'test' });
      sqlite.exec("INSERT INTO sources (id, tenant_id, type, provider, name, base_url) VALUES ('ig', 'a', 'instagram', 'scrapfly', 'Perfil', 'https://www.instagram.com/perfil/'); INSERT INTO monitoring_terms(id,tenant_id,term,action,channels_json) VALUES ('t','a','sem água','include','[\"all\"]');");
      sqlite.prepare("INSERT INTO integration_credentials (id,tenant_id,source_id,provider,label,ciphertext,initialization_vector,status,created_by) VALUES ('c','a','ig','scrapfly','Teste',?,?,'configured','user-a')").run(c.ciphertext,c.initializationVector);
      const q = queue(env); await createCollectionRun(env, 'a', 'user-a', 'manual', 'ig');
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'ERR::SCRAPE::QUOTA_LIMIT_REACHED' } }, { status: 429, headers: { 'X-Scrapfly-Api-Cost': '0' } })));
      await expect(executeJob(env, q.sent[0])).rejects.toThrow('Cota de créditos');
      await executeJob(env, q.sent[0]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(sqlite.prepare('SELECT state,attempts FROM work_jobs').get()).toMatchObject({state:'failed',attempts:1});
      expect(sqlite.prepare('SELECT last_error FROM sources').get()?.last_error).toContain('Cota de créditos');
      expect(sqlite.prepare('SELECT COUNT(*) n FROM mentions').get()).toMatchObject({n:0});
    } finally { sqlite.close(); }
  });
  it('collects only the selected eligible tenant source without dispatching unrelated pending jobs', async () => {
    const { env, sqlite } = testDatabase();
    try {
      sqlite.exec("INSERT INTO sources (id, tenant_id, type, provider, name) VALUES ('one', 'a', 'rss', 'rss', 'One'), ('two', 'a', 'rss', 'rss', 'Two'), ('foreign', 'b', 'rss', 'rss', 'Other');");
      queue(env, true);
      await createCollectionRun(env, 'a', 'user-a', 'manual', 'two');
      const q = queue(env);
      const run = await createCollectionRun(env, 'a', 'user-a', 'manual', 'one');
      expect(run.sourceCount).toBe(1);
      expect(q.sent).toHaveLength(1);
      expect(q.sent[0]).toMatchObject({ sourceId: 'one', runId: run.runId });
      await expect(createCollectionRun(env, 'a', 'user-a', 'manual', 'foreign')).rejects.toThrow();
      await expect(createCollectionRun(env, 'a', 'user-a', 'manual', '')).rejects.toThrow();
      sqlite.exec("UPDATE sources SET status = 'paused' WHERE id = 'one'");
      await expect(createCollectionRun(env, 'a', 'user-a', 'manual', 'one')).rejects.toThrow();
    } finally { sqlite.close(); }
  });
  it("preserves work when dispatch fails and never counts a duplicate delivery twice", async () => {
    const { env, sqlite } = testDatabase();
    try {
      sqlite.exec("INSERT INTO sources (id, tenant_id, type, provider, name, base_url) VALUES ('rss', 'a', 'rss', 'rss', 'Portal', 'https://portal.example/feed'); INSERT INTO monitoring_terms(id,tenant_id,term,action,channels_json) VALUES ('rss-term','a','falta de água','include','[\"rss\"]');");
      queue(env, true);
      const run = await createCollectionRun(env, 'a', 'user-a', 'manual');
      expect(run.dispatch.deferred).toBe(1);
      expect(sqlite.prepare('SELECT state FROM work_jobs').get()?.state).toBe('pending');
      const next = queue(env);
      await dispatchJobs(env, 'a');
      vi.stubGlobal('fetch', vi.fn(async () => new Response('<rss><item><title>Falta de água</title><link>https://portal.example/post</link><description>Relato</description></item></rss>')));
      await executeJob(env, next.sent[0]);
      await executeJob(env, next.sent[0]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM mentions').get()?.n).toBe(1);
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM work_jobs WHERE kind = 'classify_mention' AND state = 'pending'").get()?.n).toBe(1);
      expect(sqlite.prepare('SELECT sources_processed, mentions_created, status FROM collection_runs').get()).toMatchObject({ sources_processed: 1, mentions_created: 1, status: 'completed' });
      env.OPENAI_API_KEY = 'test';
      queue(env, true);
      expect((await dispatchJobs(env, 'a')).deferred).toBe(1);
      await recoverClassificationJobs(env, 'a');
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM work_jobs WHERE kind = 'classify_mention'").get()?.n).toBe(1);
    } finally { sqlite.close(); }
  });
  it("records failures, allows scoped retries and keeps source eligible", async () => {
    const { env, sqlite } = testDatabase();
    try {
      sqlite.exec("INSERT INTO sources (id, tenant_id, type, provider, name, base_url) VALUES ('rss', 'a', 'rss', 'rss', 'Portal', 'https://portal.example/feed'); INSERT INTO monitoring_terms(id,tenant_id,term,action,channels_json) VALUES ('rss-term','a','falta de água','include','[\"rss\"]');");
      const q = queue(env);
      await createCollectionRun(env, 'a', 'user-a', 'manual');
      vi.stubGlobal('fetch', vi.fn(async () => new Response('failure', { status: 503 })));
      for (let attempt = 0; attempt < 3; attempt++) await expect(executeJob(env, q.sent[0])).rejects.toThrow('503');
      expect(sqlite.prepare("SELECT state, total_attempts FROM work_jobs").get()).toMatchObject({ state: 'failed', total_attempts: 3 });
      expect(sqlite.prepare('SELECT status, sources_processed, error_count FROM collection_runs').get()).toMatchObject({ status: 'failed', sources_processed: 1, error_count: 1 });
      await expect(retryJob(env, 'b', q.sent[0].jobId!)).rejects.toThrow();
      await retryJob(env, 'a', q.sent[0].jobId!);
      expect(sqlite.prepare('SELECT state, attempts, total_attempts FROM work_jobs').get()).toMatchObject({ state: 'dispatched', attempts: 0, total_attempts: 3 });
      expect(sqlite.prepare('SELECT status FROM sources').get()?.status).toBe('error');
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM work_job_attempts WHERE outcome = 'failed'").get()?.n).toBe(3);
    } finally { sqlite.close(); }
  });
  it("returns completed for an empty run", async () => {
    const { env, sqlite } = testDatabase();
    try { queue(env); expect(await createCollectionRun(env, 'a', 'user-a', 'manual')).toMatchObject({ status: 'completed', sourceCount: 0 }); }
    finally { sqlite.close(); }
  });
  it('recovers an expired lease and serializes duplicate consumers', async () => {
    const { env, sqlite } = testDatabase();
    try {
      sqlite.exec("INSERT INTO sources (id, tenant_id, type, provider, name, base_url) VALUES ('rss', 'a', 'rss', 'rss', 'Portal', 'https://portal.example/feed'); INSERT INTO monitoring_terms(id,tenant_id,term,action,channels_json) VALUES ('rss-term','a','falta de água','include','[\"rss\"]');");
      const q = queue(env); await createCollectionRun(env, 'a', 'user-a', 'manual');
      sqlite.exec("UPDATE work_jobs SET state = 'processing', lease_until = datetime('now', '-1 minute'), lease_token = 'old'");
      await dispatchJobs(env, 'a');
      vi.stubGlobal('fetch', vi.fn(async () => new Response('<rss></rss>')));
      await Promise.all([executeJob(env, q.sent[1]), executeJob(env, q.sent[1])]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(sqlite.prepare('SELECT state, total_attempts FROM work_jobs').get()).toMatchObject({ state: 'completed', total_attempts: 1 });
    } finally { sqlite.close(); }
  });
});
