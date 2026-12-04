import {expect,it} from "vitest";
import {createSession} from "../src/auth";
import worker from "../src/index";
import {testDatabase} from "./database";

const origin="http://127.0.0.1:8806", city="2211001", alternate="2208007";
const scenarios=[
  {id:"agua",type:"water",title:"Interrupção no abastecimento",city},
  {id:"conta",type:"billing",title:"Questionamento de faturamento",city},
  {id:"multi",type:"water",title:"Ocorrência multiterritorial",city:alternate},
];
function setup(){
  const db=testDatabase();
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,RESPONSE_PREVIEW_ENABLED:"true",RESPONSE_WRITE_ENABLED:"true",
    SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"response-qa-synthetic-test-minimum"});
  const now=Date.now(), start=now-86400000, confirmed=new Date(now-60000).toISOString(),expires=new Date(now+86400000).toISOString();
  db.sqlite.exec(`UPDATE users SET role='tenant_admin',can_approve=1,name='Coordenação' WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role,can_approve) VALUES
    ('approver','a','Revisão','r@example.test','x','director',1),('tech','a','Técnica','t@example.test','x','technician',0),
    ('other','b','Externo','o@example.test','x','platform_admin',1);
    INSERT INTO atlas_service_grants SELECT 'a',u.id,m.ibge_code,${start},${now+86400000},0,'fixture'
      FROM users u JOIN municipalities m ON m.ibge_code IN ('${city}','${alternate}') WHERE u.tenant_id='a';
    INSERT INTO atlas_service_grants VALUES('b','other','${city}',${start},${now+86400000},0,'fixture');`);
  const plant=db.sqlite.prepare(`INSERT INTO operational_incidents
    (id,tenant_id,title,incident_type,municipality,municipality_code,status,started_at,created_at,normalized_at,valid_until,
    confirmed_at,confirmed_by,confirmation_source,created_by,public_message)
    VALUES(?,'a',?,?,?,?,'normalized',?,?,?,?,?,'approver','fixture-independent','user-a','Registro sintético confirmado')`);
  for(const item of scenarios) plant.run(item.id,item.title,item.type,item.city,item.city,confirmed,confirmed,confirmed,expires,confirmed);
  return db;
}
type Fixture=ReturnType<typeof setup>;
async function client(db:Fixture,user:string){
  const token=await createSession(db.env,user);
  async function send(path:string,body?:object,from=origin){
    return worker.fetch(new Request(origin+"/api/response/"+path,{method:body?"POST":"GET",headers:{Origin:from,
      Cookie:"observa_session="+token,"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.42"},
      body:body&&JSON.stringify(body)}),db.env);
  }
  return {
    view:(room:string)=>send("rooms/"+room),
    call:(room:string,seq:number,command:object,nonce=crypto.randomUUID(),from=origin)=>send("rooms/"+room+"/command",{expectedSeq:seq,nonce,command},from),
  };
}
async function ok(response:Response,status=201) {
  const data=await response.json<Record<string,any>>();
  expect(response.status,JSON.stringify(data)).toBe(status);
  return data;
}
const create=(id:string)=>({kind:"create",incidentId:id,title:"Sala sintética "+id});
const evidence=(room:string)=>[{id:"incident:"+room,version:"0"}];
const task={kind:"task",taskId:"t1",assigneeId:"tech",description:"Conferir a situação e registrar a evidência",
  dueAt:new Date(Date.now()+3600000).toISOString()};

it("exercises three synthetic scenarios through the API and preserves responsibility, internal SLA, decisions and scope",async()=>{
  for(const scenario of scenarios){
    const db=setup();
    try{
      const coord=await client(db,"user-a"), independent=await client(db,"approver"), tech=await client(db,"tech"), outsider=await client(db,"other");
      const id=scenario.id, start=performance.now();
      await ok(await coord.call(id,0,create(id)));
      await ok(await coord.call(id,1,{kind:"activate"}));
      const triage=performance.now()-start;
      await ok(await coord.call(id,2,{...task,assigneeId:"other"}),409);
      await ok(await coord.call(id,2,task));
      const assign=performance.now()-start;
      await ok(await coord.call(id,3,{kind:"request_close",note:"Ainda há tarefa.",refs:evidence(id)}),409);
      await ok(await tech.call(id,3,{kind:"complete",taskId:"t1",note:"Validação sintética registrada."}));
      await ok(await coord.call(id,4,{kind:"decision",note:"Decisão documentada após revisão.",refs:evidence(id)}));
      if(id==="conta"){
        await ok(await coord.call(id,5,{...task,taskId:"t2"}));
        await ok(await coord.call(id,6,{kind:"reassign",taskId:"t2",assigneeId:"user-a",note:"Ajuste de escopo."}));
        await ok(await coord.call(id,7,{kind:"cancel_task",taskId:"t2",note:"Tarefa duplicada no exercício."}));
      }
      const current=id==="conta"?8:5;
      await ok(await coord.call(id,current,{kind:"request_close",note:"Evidência documental validada.",refs:evidence(id)}));
      await ok(await coord.call(id,current+1,{kind:"close"}),409);
      const close=await Promise.all([independent.call(id,current+1,{kind:"close"}),independent.call(id,current+1,{kind:"close"})]);
      expect(close.map(r=>r.status).sort()).toEqual([201,409]);
      await ok(await coord.call(id,current+2,{kind:"review",note:"Aprendizado interno do exercício sintético."}));
      const duration=performance.now()-start;
      const final=await ok(await coord.view(id),200);
      expect(final.room.status).toBe("closed");
      expect(final.timeline.length).toBe(current+3);
      expect(final.timeline.every((event:{actorId:string;at:string})=>event.actorId&&event.at)).toBe(true);
      expect(final.sla[0].status).toBe("completed_on_time");
      if(id==="conta")expect(final.sla[1].status).toBe("cancelled");
      expect((await outsider.view(id)).status).toBe(404);
      expect(db.sqlite.prepare("SELECT status FROM operational_incidents WHERE id=?").get(id)?.status).toBe("normalized");
      if(id==="multi"){
        db.sqlite.exec("DELETE FROM atlas_service_grants WHERE actor_id='tech' AND municipality_code='2208007'");
        expect((await tech.view(id)).status).toBe(404);
      }
      await ok(await coord.call(id,current+3,{kind:"reopen",note:"Novo ciclo de revisão no cenário sintético."}));
      expect((await ok(await coord.view(id),200)).room).toMatchObject({status:"active",reviewed:false,closure:null});
      console.info("response-tabletop",JSON.stringify({scenario:scenario.id,events:current+3,triageMs:triage,
        assignmentMs:assign,throughClosureAndReviewMs:duration,providerCalls:0}));
    }finally{db.sqlite.close();}
  }
});

it("revalidates ACL and evidence in the write statement after a successful precheck",async()=>{
  const db=setup();
  try{
    const coord=await client(db,"user-a"), independent=await client(db,"approver"), id=scenarios[0].id;
    await ok(await coord.call(id,0,create(id)));await ok(await coord.call(id,1,{kind:"activate"}));
    const batch=db.env.DB.batch.bind(db.env.DB);
    let attempts=0;
    db.env.DB.batch=(...args:Parameters<D1Database["batch"]>)=>{
      attempts++;db.sqlite.exec("DELETE FROM atlas_service_grants WHERE actor_id='user-a' AND municipality_code='2211001'");
      return batch(...args);
    };
    const blocked=await coord.call(id,2,{kind:"decision",note:"Tentativa sintética entre leitura e escrita.",refs:evidence(id)});
    expect([404,409]).toContain(blocked.status);
    expect(attempts).toBe(1);
    expect(db.sqlite.prepare("SELECT MAX(seq) AS seq FROM response_events").get()?.seq).toBe(2);
    db.env.DB.batch=batch;
    db.sqlite.exec(`INSERT INTO atlas_service_grants VALUES('a','user-a','${city}',0,9999999999999,0,'restored');`);
    await ok(await coord.call(id,2,{kind:"request_close",note:"Solicitação válida.",refs:evidence(id)}));
    db.env.DB.batch=(...args:Parameters<D1Database["batch"]>)=>{
      attempts++;db.sqlite.exec("UPDATE operational_incidents SET version=1 WHERE id='agua'");
      return batch(...args);
    };
    await ok(await independent.call(id,3,{kind:"close"}),409);
    expect(attempts).toBe(2);
    expect(db.sqlite.prepare("SELECT MAX(seq) AS seq FROM response_events").get()?.seq).toBe(3);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type='response'").get()?.n).toBe(3);
  }finally{db.sqlite.close();}
});

it("returns persistent receipts without duplicating events and closes the perimeter on revoked sessions or feature flags",async()=>{
  const db=setup();
  try{
    const coord=await client(db,"user-a"), id="agua", n=crypto.randomUUID();
    const attempts=await Promise.all([coord.call(id,0,create(id),n),coord.call(id,0,create(id),n)]);
    expect(attempts.map(r=>r.status).sort()).toEqual([200,201]);
    await ok(await coord.call(id,0,{...create(id),title:"Outro comando"},n),409);
    await ok(await coord.call(id,1,{kind:"activate"},crypto.randomUUID(),"https://other.example"),403);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM response_events").get()?.n).toBe(1);
    expect(()=>db.sqlite.exec("UPDATE response_events SET kind='activate'")).toThrow();
    expect(()=>db.sqlite.exec("DELETE FROM response_events")).toThrow();
    db.env.RESPONSE_WRITE_ENABLED="false";
    await ok(await coord.call(id,1,{kind:"activate"}),409);
    await ok(await coord.view(id),200);
    db.env.RESPONSE_PREVIEW_ENABLED="false";
    await ok(await coord.view(id),404);
    db.env.RESPONSE_PREVIEW_ENABLED="true";
    db.sqlite.exec("DELETE FROM sessions");
    await ok(await coord.view(id),401);
  }finally{db.sqlite.close();}
});
