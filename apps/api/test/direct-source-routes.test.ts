import {expect,it} from 'vitest';
import {testDatabase} from './database';
import {createSession,sessionCookie} from '../src/auth';
import worker from '../src/index';
it('restricts portal reconfiguration to administrators and the current tenant, preserving existing source identity',async()=>{
 const {env,sqlite}=testDatabase();try{
  env.WEB_ORIGIN='https://app.example.test';
  sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name) VALUES('own','a','rss','rss','Conecta'),('other','b','rss','rss','Outro'); INSERT INTO monitoring_terms(id,tenant_id,term,channels_json) VALUES('term','a','sem água','[\"instagram\"]');");
  const token=await createSession(env,'user-a');
  const send=(path:string,method:string,body:unknown)=>worker.fetch(new Request('https://app.example.test'+path,{method,headers:{Origin:env.WEB_ORIGIN,Cookie:sessionCookie(token,env),'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
  const body={baseUrl:'https://portal.example/',config:{wordpress:true}};
  expect((await send('/api/sources/other/direct','PUT',body)).status).toBe(404);
  expect((await send('/api/sources/own/direct','PUT',{baseUrl:'http://127.0.0.1/'})).status).toBe(400);
  expect((await send('/api/sources/own/direct','PUT',body)).status).toBe(200);
  expect(sqlite.prepare("SELECT name,provider,type FROM sources WHERE id='own'").get()).toMatchObject({name:'Conecta',provider:'direct',type:'news_portal'});
  expect((await send('/api/monitoring-terms/term','PATCH',{channels:['instagram','web']})).status).toBe(200);
  expect(JSON.parse((sqlite.prepare("SELECT channels_json FROM monitoring_terms WHERE id='term'").get() as any).channels_json)).toEqual(['instagram','web']);
  sqlite.exec("UPDATE users SET role='director'");
  expect((await send('/api/sources/own/direct','PUT',body)).status).toBe(403);
 }finally{sqlite.close();}
});
