import {afterEach,expect,it,vi} from 'vitest';
import {testDatabase} from './database';
import {deleteSource} from '../src/source-deletion';
import {listSources} from '../src/data';
import {createCollectionRun,executeJob,retryJob} from '../src/jobs';
import {createSession,sessionCookie} from '../src/auth';
import worker from '../src/index';
import type {CollectionMessage} from '../src/types';
afterEach(()=>vi.unstubAllGlobals());
it('deletes a source without losing history, removes secrets and cancels queued work idempotently',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name,base_url) VALUES('own','a','rss','rss','Fonte','https://example.com/feed'),('other','b','rss','rss','Outra','https://example.com/feed'); INSERT INTO mentions(id,tenant_id,source_id,content,content_hash,channel) VALUES('m','a','own','Histórico','h','rss'); INSERT INTO integration_credentials(id,tenant_id,source_id,provider,label,ciphertext,initialization_vector,created_by) VALUES('c','a','own','rss','Credencial','cipher','iv','user-a');");
  const sent:CollectionMessage[]=[];env.COLLECTION_QUEUE={send:async(m:CollectionMessage)=>{sent.push(m);}} as any;await createCollectionRun(env,'a','user-a','manual','own');
  sqlite.exec("INSERT INTO work_jobs(id,tenant_id,source_id,kind,state,last_error) VALUES('old-failure','a','own','collect_source','failed','Falha histórica');");
  await deleteSource(env,'a','own','user-a');await deleteSource(env,'a','own','user-a');expect(await listSources(env,'a')).toEqual([]);expect(sqlite.prepare('SELECT content,source_id FROM mentions').get()).toMatchObject({content:'Histórico',source_id:'own'});expect(sqlite.prepare('SELECT count(*) n FROM integration_credentials').get()).toMatchObject({n:0});expect(sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE action='source.deleted'").get()).toMatchObject({n:1});
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);await executeJob(env,sent[0]);expect(fetcher).not.toHaveBeenCalled();expect(sqlite.prepare('SELECT state FROM work_jobs').get()).toMatchObject({state:'completed'});expect(sqlite.prepare('SELECT status FROM collection_runs').get()).toMatchObject({status:'completed'});await expect(createCollectionRun(env,'a','user-a','manual','own')).rejects.toThrow();
  expect(sqlite.prepare("SELECT state,last_error FROM work_jobs WHERE id='old-failure'").get()).toMatchObject({state:'failed',last_error:'Falha histórica'});await expect(retryJob(env,'a','old-failure')).rejects.toThrow();
  env.WEB_ORIGIN='https://app.example'; const token=await createSession(env,'user-a');const call=(id:string,cookie=true)=>worker.fetch(new Request('https://app.example/api/sources/'+id,{method:'DELETE',headers:{Origin:env.WEB_ORIGIN,...(cookie?{Cookie:sessionCookie(token,env)}:{})}}),env);
  expect((await call('other')).status).toBe(404);expect((await call('own',false)).status).toBe(401);sqlite.exec("UPDATE users SET role='director'");expect((await call('own')).status).toBe(403);sqlite.exec("UPDATE users SET role='technician'");expect((await call('own')).status).toBe(200);
  const cred=await worker.fetch(new Request('https://app.example/api/sources/own/credentials',{method:'POST',headers:{Origin:env.WEB_ORIGIN,Cookie:sessionCookie(token,env),'Content-Type':'application/json'},body:JSON.stringify({credentials:{apiKey:'test'}})}),env);expect(cred.status).toBe(404);
 }finally{sqlite.close();}
});
it('does not persist new mentions from a request that finishes after source deletion',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name,base_url) VALUES('s','a','rss','rss','Fonte','https://example.com/feed'); INSERT INTO monitoring_terms(id,tenant_id,term,channels_json) VALUES('t','a','sem água','[\"all\"]');");
  let finish!:(r:Response)=>void;let started!:()=>void;const entered=new Promise<void>(r=>started=r);vi.stubGlobal('fetch',vi.fn(()=>{started();return new Promise<Response>(r=>finish=r);}));const sent:CollectionMessage[]=[];env.COLLECTION_QUEUE={send:async(m:CollectionMessage)=>{sent.push(m);}} as any;await createCollectionRun(env,'a','user-a','manual','s');const running=executeJob(env,sent[0]);await entered;await deleteSource(env,'a','s','user-a');finish(new Response('<rss><item><title>sem água</title><link>https://example.com/post</link><description>sem água no bairro</description></item></rss>'));await expect(running).rejects.toThrow('Trabalho assumido');expect(sqlite.prepare('SELECT count(*) n FROM mentions').get()).toMatchObject({n:0});expect(sqlite.prepare('SELECT status FROM sources').get()).toMatchObject({status:'paused'});
 }finally{sqlite.close();}
});
