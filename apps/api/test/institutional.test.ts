import {expect,it} from "vitest";
import {createSession} from "../src/auth";
import worker from "../src/index";
import {testDatabase} from "./database";

const origin="http://127.0.0.1:8819",city="2211001";
const reference={id:"memory:section",version:"v1"};
const supporting={id:"memory:minutes",version:"v2"};
const institution={kind:"institution",title:"Órgão sintético",category:"legislative",competence:"Competência no exercício",ref:reference};
const proposal={kind:"act",institutionId:"org",title:"Proposição de teste",actKind:"proposal",stage:"published",number:"PL-001",
  publishedAt:Date.now()-60000,ref:reference};
const meeting={kind:"meeting",institutionId:"org",title:"Reunião de teste",start:Date.now()-60000,end:Date.now()-30000,status:"held",ref:reference};
const commitment={kind:"create",record:{institutionId:"org",meetingId:"meeting",description:"Ação de acompanhamento sintética",
  ownerId:"tech",dueAt:Date.now()-10000,origin:reference}};
const transition={kind:"complete",reason:"Atividade verificada na ata sintética.",ref:supporting};

function fixture(){
  const db=testDatabase(),now=Date.now();
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,INSTITUTIONAL_ENABLED:"true",INSTITUTIONAL_WRITE_ENABLED:"true",
    SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"institutional-local-qa-not-production",MEMORY_PREVIEW_ENABLED:"true",SENTINEL_ENABLED:"true"});
  db.sqlite.exec(`UPDATE users SET role='tenant_admin' WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role) VALUES
     ('platform','a','Plataforma','platform@example.test','x','platform_admin'),
     ('tech','a','Técnica','tech@example.test','x','technician'),
     ('othertech','a','Outro técnico','othertech@example.test','x','technician'),
     ('operator','a','Operação','operator@example.test','x','operator'),
     ('director','a','Direção','director@example.test','x','director'),
     ('outside','b','Outra organização','outside@example.test','x','platform_admin');
    INSERT INTO atlas_service_grants SELECT tenant_id,id,'${city}',${now-200000},${now+86400000},0,'fixture' FROM users;
    INSERT INTO memory_documents(tenant_id,id,title,created_at) VALUES
      ('a','public','Processo legislativo sintético',${now-3000}),('a','meeting-log','Ata sintética',${now-3000});
    INSERT INTO memory_grants(tenant_id,document_id,actor_id)
      SELECT 'a',d.id,u.id FROM memory_documents d CROSS JOIN users u WHERE d.tenant_id='a' AND u.tenant_id='a';
    INSERT INTO memory_versions(tenant_id,document_id,id,version_no,kind,valid_from,valid_until,content_sha256,source_locator,
      created_by,original_bytes,manifest_sha256)
    VALUES ('a','public','v1',1,'institutional_reference',${now-2000},${now+86400000},'${"a".repeat(64)}','local','user-a',100,'${"a".repeat(64)}'),
      ('a','meeting-log','v2',1,'institutional_reference',${now-2000},${now+86400000},'${"a".repeat(64)}','local','user-a',100,'${"a".repeat(64)}');
    INSERT INTO memory_chunks(tenant_id,version_id,id,ordinal,locator,text,search_text)
    VALUES('a','v1','section',0,'Seção 1','Fonte sintética','fonte sintetica'),('a','v2','minutes',0,'Seção 1','Ata sintética','ata sintetica');
    UPDATE memory_versions SET state='approved',approved_by='director',approved_at=${now-1000};
    INSERT INTO atlas_memory_links VALUES ('a','public','v1','${city}','director',${now-1000},'fixture'),
      ('a','meeting-log','v2','${city}','director',${now-1000},'fixture');`);
  return db;
}
type Db=ReturnType<typeof fixture>;
async function client(db:Db,user:string){
  const token=await createSession(db.env,user);
  const send=(path:string,body?:unknown,from=origin)=>worker.fetch(new Request(origin+"/api/institutional/"+path,{
    method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,headers:{Origin:from,Cookie:"observa_session="+token,
      "Content-Type":"application/json","CF-Connecting-IP":"192.0.2.19"}}),db.env);
  return {send,
    entry:(id:string,expected:number,command:unknown,nonce=crypto.randomUUID())=>send(city+"/records/"+id,{expected,nonce,command}),
    change:(id:string,expected:number,command:unknown,nonce=crypto.randomUUID())=>send(city+"/commitments/"+id,{expected,nonce,command})};
}
async function check(p:Promise<Response>,status=200){
  const response=await p,data=await response.json<Record<string,any>>();
  expect(response.status,JSON.stringify(data)).toBe(status);
  return data;
}
async function setup(db:Db){
  const admin=await client(db,"user-a");
  for(const [key,raw] of [["org",institution],["meeting",meeting],["proposal",proposal]] as const)
    await check(admin.entry(key,0,raw),201);
  return admin;
}
it("tracks a documented meeting and published proposal as distinct records and maintains authorized immutable versions",async()=>{
  const db=fixture();
  try {
    const admin=await setup(db),director=await client(db,"director"),operator=await client(db,"operator"),platform=await client(db,"platform");
    expect((await check(director.send(city))).entries.map((r:any)=>r.entry.kind)).toEqual(["act","institution","meeting"]);
    expect((await check(director.send(city))).entries[0].entry).toMatchObject({actKind:"proposal",stage:"published",legalFrom:null});
    await check(admin.entry("proposal",1,{...proposal,actKind:"norm"}),409);
    await check(admin.entry("duplicate",0,{...proposal,number:"pl-001"}),409);
    await check(admin.entry("proposal",1,{...proposal,legalFrom:Date.now()}),400);
    await check(operator.entry("made-up",0,institution),404);
    await check(director.entry("made-up",0,institution),404);
    await check(admin.entry("cross-link",0,{...meeting,institutionId:"other-object"}),409);
    const nonce=crypto.randomUUID();
    await check(platform.entry("proposal",1,{...proposal,title:"Proposição com atualização"},nonce),201);
    expect(await check(platform.entry("proposal",1,{...proposal,title:"Proposição com atualização"},nonce))).toMatchObject({revision:2,replayed:true});
    await check(platform.entry("proposal",1,{...proposal,title:"Outro conteúdo"},nonce),409);
    expect((await check(director.send(city+"/records/proposal"))).items.map((i:any)=>i.revision)).toEqual([2,1]);
    expect((await check(director.send(city+"/context"))).sources.every((s:any)=>s.enabled===false)).toBe(true);
    const outsider=await client(db,"outside");
    expect((await check(outsider.send(city))).entries).toEqual([]);
    await check(outsider.send(city+"/records/proposal"),404);
    await check(admin.send("2208007"),404);
    expect(()=>db.sqlite.exec("UPDATE institutional_records SET archived=1 WHERE id='proposal'")).toThrow(/immutable/);
    await check(admin.entry("org",1,{...institution,archived:true}),201);
    expect((await check(director.send(city))).entries).toEqual([]);
  } finally {db.sqlite.close();}
});
it("keeps document history after supersession while excluding the superseded reference from writes",async()=>{
  const db=fixture(),now=Date.now();
  try{
    const admin=await setup(db);
    db.sqlite.exec(`INSERT INTO memory_versions(tenant_id,document_id,id,version_no,kind,valid_from,valid_until,content_sha256,
      source_locator,created_by,original_bytes,manifest_sha256)
      SELECT tenant_id,document_id,'next-v1',2,kind,valid_from,valid_until,content_sha256,source_locator,created_by,original_bytes,
        manifest_sha256 FROM memory_versions WHERE id='v1';
      INSERT INTO memory_chunks VALUES ('a','next-v1','next-section',0,'Página 2','Versão nova','versao nova');
      UPDATE memory_versions SET state='approved',approved_by='director',approved_at=${now} WHERE id='next-v1';
      INSERT INTO atlas_memory_links VALUES('a','public','next-v1','${city}','director',${now},'fixture');`);
    expect((await check(admin.send(city))).entries).toEqual([]);
    await check(admin.entry("org",1,institution),409);
    const ref={id:"memory:next-section",version:"next-v1"};
    await check(admin.entry("org",1,{...institution,ref}),201);
    await check(admin.entry("proposal",1,{...proposal,ref}),201);
    const history=(await check(admin.send(city+"/records/proposal"))).items;
    expect(history.map((r:any)=>[r.revision,r.entry.ref.version])).toEqual([[2,"next-v1"],[1,"v1"]]);
    expect(history[1].source).toMatchObject({documentId:"public",locator:"Seção 1"});
    db.sqlite.exec("DELETE FROM memory_grants WHERE actor_id='user-a' AND document_id='public'");
    await check(admin.send(city+"/records/proposal"),404);
  }finally{db.sqlite.close();}
});
it("records deadlines, races, idempotency, cancellations and reopenings under the real role matrix",async()=>{
  const db=fixture();
  try{
    const admin=await setup(db),tech=await client(db,"tech"),othertech=await client(db,"othertech"),outsider=await client(db,"outside");
    const nonce=crypto.randomUUID();
    await check(admin.change("action",0,commitment,nonce),201);
    expect(await check(admin.change("action",0,commitment,nonce))).toMatchObject({revision:1,replayed:true});
    expect((await check(tech.send(city))).commitments[0]).toMatchObject({due:"overdue",status:"open"});
    await check(othertech.change("action",1,transition),404);
    await check(tech.change("action",1,{...transition,kind:"cancel"}),404);
    await check(outsider.change("action",1,transition),409);
    const responses=await Promise.all([tech.change("action",1,transition),tech.change("action",1,transition)]);
    expect(responses.map(r=>r.status).sort()).toEqual([201,409]);
    await check(admin.change("action",2,{...transition,kind:"reopen"}),201);
    await check(admin.change("action",3,{...transition,kind:"cancel"}),201);
    const audit=db.sqlite.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE entity_type='institutional' AND entity_id='action'").get();
    expect(Number(audit?.total)).toBe(4);
    db.sqlite.exec("UPDATE memory_versions SET state='revoked' WHERE id='v2'");
    const log=(await check(admin.send(city+"/commitments/action"))).items;
    expect(log.map((r:any)=>r.kind)).toEqual(["cancel","reopen","complete","create"]);
    expect(log[0]).toMatchObject({referenceAvailable:false,reason:null,ref:null});
    await check(admin.change("action",4,{...transition,kind:"reopen"}),404);
    db.env.INSTITUTIONAL_WRITE_ENABLED="false";
    await check(admin.change("action",4,{...transition,kind:"reopen",ref:reference}),409);
    db.env.INSTITUTIONAL_ENABLED="false";
    await check(admin.send(city),404);
  }finally{db.sqlite.close();}
});
it.each(["source","responsible","municipality","session"] as const)("blocks the atomic append when %s is revoked at the batch boundary",async revocation=>{
  const db=fixture();
  try{
    const admin=await setup(db);
    await check(admin.change("action",0,commitment),201);
    const run=db.env.DB.batch.bind(db.env.DB);
    let intercepted=0;
    db.env.DB.batch=(async statements=>{
      if(statements.length===2){
        intercepted++;
        const statements={
          source:"UPDATE memory_versions SET state='revoked' WHERE id='v2'",
          responsible:"UPDATE users SET status='disabled' WHERE id='tech'",
          municipality:"DELETE FROM atlas_service_grants WHERE actor_id='user-a'",
          session:"DELETE FROM sessions WHERE user_id='user-a'",
        };
        db.sqlite.exec(statements[revocation]);
      }
      return run(statements);
    }) as typeof db.env.DB.batch;
    await check(admin.change("action",1,transition),409);
    expect(intercepted).toBe(1);
    expect(Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM institutional_events").get()?.n)).toBe(1);
    expect(Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id='action'").get()?.n)).toBe(1);
  }finally{db.sqlite.close();}
});
