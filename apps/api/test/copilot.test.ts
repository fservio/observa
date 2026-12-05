import {expect,it,vi} from "vitest";
import {createSession} from "../src/auth";
import {MODELS} from "../src/ai-core/config";
import {listPilotUsage,reconcileRun} from "../src/ai-core/ledger";
import {atlasWindow} from "../src/atlas/repository";
import {testDatabase} from "./database";
import worker from "../src/index";
import {reserveOperation,finishOperation} from "../src/copilot/ledger";
import type {AuthUser} from "../src/types";

const origin="http://127.0.0.1:8799", path="/api/copilot", city="2211001";
const now=Date.now(), week=atlasWindow(7,now);
const within=new Date(week.endMs-3600000).toISOString(), future=new Date(now+86400000).toISOString();
const quote="A vistoria institucional deve registrar a situação do abastecimento no formulário interno.";
const actor={id:"user-a",tenantId:"a",role:"platform_admin"} as AuthUser;

function fixture(preview=true){
  const db=testDatabase();
  Object.assign(db.env,{
    APP_ENV:"staging",WEB_ORIGIN:origin,COPILOT_ENABLED:"true",COPILOT_AI_EGRESS_ENABLED:"true",
    COPILOT_RELEASE_APPROVED:"true",COPILOT_PREVIEW_ENABLED:String(preview),AI_CORE_ENABLED:"true",
    ATLAS_ENABLED:"true",ATLAS_RELEASE_APPROVED:"true",MEMORY_ENABLED:"true",MEMORY_RELEASE_APPROVED:"true",
    MEMORY_AI_EGRESS_ENABLED:"true",NEXUS_ENABLED:"true",SENTINEL_ENABLED:"true",RADAR_PREVIEW_ENABLED:"true",
    SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"synthetic-copilot-key-at-least-32-bytes",OPENAI_API_KEY:"fixture-never-sent",
  });
  db.sqlite.exec(`UPDATE users SET role='platform_admin',can_approve=1 WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role,can_approve) VALUES
    ('reader','a','Revisora','r@example.test','fixture','tenant_admin',1),
    ('other','b','Outra','b@example.test','fixture','platform_admin',1);
    INSERT INTO ai_core_tenant_settings(tenant_id,enabled,daily_micro_usd,routine_model,strategic_model,updated_by)
      VALUES ('a',1,500000,'${MODELS[0].id}','${MODELS[0].id}','user-a');
    INSERT INTO copilot_mode_policy VALUES
      ('a','knowledge',1,'fixture-approved'),('a','territory',1,'fixture-approved'),
      ('a','crisis',1,'fixture-approved'),('a','executive',1,'fixture-approved'),('a','editorial',1,'fixture-approved');
    INSERT INTO atlas_service_grants VALUES
      ('a','user-a','${city}',${now-100000},${now+500000},${week.startMs-1000},'fixture-grant'),
      ('b','other','2207702',${now-100000},${now+500000},${week.startMs-1000},'fixture-other');
    INSERT INTO mentions(id,tenant_id,content,content_hash,channel,captured_at,published_at,municipality_code,classification_status,status)
      VALUES ('m1','a','Relato sintético','hash1','rss','${within}','${within}','${city}','completed','new'),
      ('m2','b','OUTRO-TENANT-FIXTURE','hash2','rss','${within}','${within}','${city}','completed','new');
    INSERT INTO cases(id,tenant_id,title,category,severity,municipality_code,created_at)
      VALUES ('case-a','a','Caso sintético','water','P2','${city}','${within}');
    INSERT INTO sentinel_alerts(id,tenant_id,case_id,kind,priority,opened_at,evidence_json)
      VALUES('a-alert','a','case-a','severity_p2',2,'${within}','{}');
    INSERT INTO operational_incidents(id,tenant_id,title,incident_type,municipality,municipality_code,started_at,created_at,
      created_by,status,public_message,confirmed_at,confirmed_by,valid_until)
      VALUES('op-a','a','Registro sintético','water','Teresina','${city}','${within}','${within}','user-a','confirmed',
      'A nota pública registra intervenção no sistema durante a janela observada.','${within}','reader','${future}'),
      ('op-old','a','Registro vencido','water','Teresina','${city}','${within}','${within}','user-a','confirmed',
      'MENSAGEM VENCIDA NÃO DEVE SAIR','${within}','reader','${within}');
    INSERT INTO memory_documents(tenant_id,id,title,created_at) VALUES('a','doc-a','Protocolo sintético',${now-3000});
    INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES('a','doc-a','user-a');
    INSERT INTO memory_versions(tenant_id,document_id,id,version_no,kind,valid_from,valid_until,egress,content_sha256,source_locator,
      created_by,original_bytes,manifest_sha256)
      VALUES('a','doc-a','v-a',1,'institutional_reference',${now-3000},${now+100000},1,'${"a".repeat(64)}','fixture.txt',
      'user-a',100,'${"b".repeat(64)}');
    INSERT INTO memory_chunks(tenant_id,version_id,id,ordinal,locator,text,search_text)
      VALUES('a','v-a','chunk-a',0,'Seção 2','${quote}','a vistoria institucional deve registrar a situacao do abastecimento no formulario interno');
    UPDATE memory_versions SET state='approved',approved_by='reader',approved_at=${now-1000} WHERE id='v-a';
  `);
  return db;
}
type Fixture=ReturnType<typeof fixture>;
function invoke(db:Fixture,token:string,p:string,body?:object,from=origin){
  return worker.fetch(new Request(origin+path+p,{method:body?"POST":"GET",headers:{Origin:from,
    Cookie:"observa_session="+token,"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.77"},body:body&&JSON.stringify(body)}),db.env);
}
async function payload(response:Response,status:number){
  const value=await response.json() as Record<string,any>;
  expect(response.status,JSON.stringify(value)).toBe(status);
  return value;
}
const options=async(db:Fixture,token:string)=>payload(await invoke(db,token,"/options"),200);
const ask=(revision:string,rest:Record<string,unknown>={})=>({mode:"knowledge",question:"vistoria",sessionRevision:revision,nonce:crypto.randomUUID(),...rest});
type Sent={task:string;question:string;evidence:{id:string;version:string;text:string;kind:string}[]};
function mockResponse(init:RequestInit){
  const sent=JSON.parse(String(init.body));
  expect(sent.tools).toEqual([]);
  expect(sent.store).toBe(false);
  const input=JSON.parse(sent.input) as Sent;
  const source=input.evidence[0];
  const kind=source.kind==="approved_fact"?"confirmed":source.kind;
  return Response.json({id:"resp_fixture",status:"completed",model:sent.model,service_tier:"default",usage:{input_tokens:100,output_tokens:20},
    output:[{type:"message",content:[{type:"output_text",text:JSON.stringify({claims:[{kind,text:source.text,
      refs:[{id:source.id,version:source.version,quote:source.text}]}],gaps:[],nextSteps:["Revisar a fonte."],draft:""})}]}]});
}

it("returns verified monitoring evidence with Memory disabled and no document upload",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    env.MEMORY_ENABLED="false";
    sqlite.exec(`INSERT INTO sources (id,tenant_id,type,provider,name,base_url)
      VALUES ('news','a','news_portal','direct','Portal','https://portal.example.test');
      UPDATE mentions SET source_id='news',title='Relato de Parnaíba',canonical_url='https://portal.example.test/noticia',
        content='Moradores relatam interrupção no abastecimento.',classification_evidence_json=json_array('Moradores relatam interrupção no abastecimento.'),
        classification_kind='complaint',relevance_score=.95 WHERE id='m1';
      INSERT INTO historical_recovery_items(tenant_id,mention_id,position,content_hash,state,outcome,source_mode)
        VALUES('a','m1',1,'hash1','completed','classified','radar');`);
    const token=await createSession(env,"user-a"),available=await options(db,token);
    const result=await payload(await invoke(db,token,"/ask",ask(available.revision,{question:"Parnaíba"})),200);
    expect(result).toMatchObject({status:"evidence_only",references:[{id:"report-m1",kind:"public_report",
      excerpt:"Moradores relatam interrupção no abastecimento.",link:"#/ia-core?mencao=m1"}]});
  } finally { sqlite.close(); }
});

it("queries authorized Atlas, Sentinel, Nexus and Memory in preview without sending private data",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try{
    const token=await createSession(env,"user-a"),other=await createSession(env,"other");
    const fetcher=vi.fn();
    vi.stubGlobal("fetch",fetcher);
    const available=await options(db,token);
    expect(available).toMatchObject({preview:true,hybrid:false,municipalities:[{id:city}]});
    expect(available.modes).toHaveLength(5);
    expect(available).not.toHaveProperty("sessionId");
    const references=await payload(await invoke(db,token,"/ask",ask(available.revision)),200);
    expect(references).toMatchObject({status:"evidence_only",references:[{kind:"institutional_reference",version:"v-a",excerpt:quote}]});
    const operational=await payload(await invoke(db,token,"/ask",ask(available.revision,{mode:"crisis",municipality:city,question:"Quais alertas?"})),200);
    expect(operational.references.map((ref:any)=>ref.id)).toEqual(["territory:"+city,"sentinel:"+city,"nexus:"+city,"incident:op-a"]);
    expect(operational.references[0]).toMatchObject({kind:"observed_record",scope:"Teresina · área autorizada",period:{endExclusive:new Date(week.endMs).toISOString()}});
    expect(JSON.stringify(operational)).not.toMatch(/OUTRO-TENANT|MENSAGEM VENCIDA/);
    expect(await payload(await invoke(db,token,"/ask",ask(available.revision,{mode:"executive",municipality:city})),200)).toMatchObject({status:"evidence_only"});
    expect(await payload(await invoke(db,token,"/ask",ask(available.revision,{mode:"editorial",municipality:city})),200)).toMatchObject({status:"evidence_only"});
    expect(await payload(await invoke(db,token,"/ask",ask(available.revision,{question:"astronomia"})),200)).toMatchObject({status:"insufficient",reason:"no_evidence"});
    const outsider=await options(db,other);
    expect(await payload(await invoke(db,other,"/ask",ask(outsider.revision)),200)).toMatchObject({status:"insufficient"});
    expect((await invoke(db,other,"/ask",ask(outsider.revision,{mode:"territory",municipality:city}))).status).toBe(404);
    expect((await invoke(db,token,"/ask",ask(available.revision,{tenant:"b"}))).status).toBe(400);
    expect((await invoke(db,token,"/ask",ask(available.revision),"https://unauthorized.example.test")).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT count(*) n FROM ai_core_runs").get()?.n).toBe(0);
  } finally {vi.unstubAllGlobals();sqlite.close();}
});

it("uses granular roles, rejects rotated sessions and invalidates options when document access expires",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try{
    const token=await createSession(env,"user-a"),second=await createSession(env,"user-a");
    const first=await options(db,token);
    expect((await invoke(db,second,"/ask",ask(first.revision))).status).toBe(409);
    for(const [role,allowed] of [
      ["director",["executive","territory","knowledge"]],
      ["technician",["crisis","territory","knowledge"]],
      ["operator",["crisis","territory","knowledge","editorial"]],
      ["tenant_admin",["executive","crisis","territory","knowledge","editorial"]],
      ["platform_admin",["executive","crisis","territory","knowledge","editorial"]],
    ] as const){
      sqlite.prepare("UPDATE users SET role=? WHERE id='user-a'").run(role);
      expect((await options(db,token)).modes).toEqual(allowed);
    }
    sqlite.exec("UPDATE memory_grants SET expires_at=0 WHERE actor_id='user-a'");
    expect((await invoke(db,token,"/ask",ask(first.revision))).status).toBe(409);
    const complete=await options(db,token);
    sqlite.prepare("UPDATE atlas_service_grants SET history_from_ms=? WHERE actor_id='user-a'").run(week.endMs-1);
    expect(await payload(await invoke(db,token,"/ask",ask((await options(db,token)).revision,{mode:"territory",municipality:city})),200))
      .toMatchObject({status:"insufficient",reason:"incomplete_scope"});
    expect(await payload(await invoke(db,token,"/ask",ask((await options(db,token)).revision)),200)).toMatchObject({status:"insufficient"});
    expect(complete.revision).not.toBe(first.revision);
    sqlite.exec("DELETE FROM sessions WHERE user_id='user-a'");
    expect((await invoke(db,token,"/options")).status).toBe(401);
  }finally{sqlite.close();}
});

it("reserves and settles the real shared ledger and makes repeat submissions idempotent",async()=>{
  const db=fixture(false),{env,sqlite}=db;
  try{
    const token=await createSession(env,"user-a");
    const fetcher=vi.fn(async (_url:string,init:RequestInit)=>{
      expect(sqlite.prepare("SELECT state FROM ai_core_runs WHERE copilot_mode='knowledge'").get()?.state).toBe("reserved");
      expect(String(init.body)).not.toContain("MARCADOR-PRIVADO");
      return mockResponse(init);
    });
    vi.stubGlobal("fetch",fetcher);
    const input=ask((await options(db,token)).revision,{question:"vistoria MARCADOR-PRIVADO"});
    const result=await payload(await invoke(db,token,"/ask",input),200);
    expect(result).toMatchObject({status:"answered",result:{requiresHumanReview:true,answer:{claims:[{kind:"institutional_reference"}]}}});
    expect((await invoke(db,token,"/ask",input)).status).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await listPilotUsage(env.DB,"a")).totals).toMatchObject({charged:200,pending:0});
    expect(sqlite.prepare("SELECT active FROM copilot_operations").get()?.active).toBe(0);
    expect(JSON.stringify(sqlite.prepare("SELECT metadata_json FROM audit_logs WHERE entity_type='copilot'").all())).not.toContain("MARCADOR-PRIVADO");
  }finally{vi.unstubAllGlobals();sqlite.close();}
});

it("suppresses the answer on revocation during processing and reconciles a later unknown charge",async()=>{
  const db=fixture(false),{env,sqlite}=db;
  try{
    const token=await createSession(env,"user-a");
    vi.stubGlobal("fetch",vi.fn(async (_url:string,init:RequestInit)=>{
      sqlite.exec("DELETE FROM memory_grants WHERE tenant_id='a' AND actor_id='user-a'");
      return mockResponse(init);
    }));
    const response=await payload(await invoke(db,token,"/ask",ask((await options(db,token)).revision)),409);
    expect(response).not.toHaveProperty("result");
    expect(sqlite.prepare("SELECT state FROM ai_core_runs").get()?.state).toBe("settled");
    sqlite.exec("INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES('a','doc-a','user-a')");
    vi.stubGlobal("fetch",vi.fn(async()=>{throw new DOMException("private test detail","TimeoutError");}));
    const failure=await payload(await invoke(db,token,"/ask",ask((await options(db,token)).revision)),503);
    expect(JSON.stringify(failure)).not.toContain("private test detail");
    const unknown=sqlite.prepare("SELECT request_id,charged_micro_usd FROM ai_core_runs WHERE state='unknown'").get()!;
    expect(Number(unknown.charged_micro_usd)).toBeGreaterThan(0);
    expect(await reconcileRun(env.DB,"a","user-a",String(unknown.request_id),5,"receipt_fixture_copilot")).toEqual({reconciled:true});
  }finally{vi.unstubAllGlobals();sqlite.close();}
});

it("limits simultaneous requests per actor and keeps completed idempotency keys",async()=>{
  const db=fixture(false),{env,sqlite}=db;
  try{
    const ids=["a1","a2","a3"];
    const locked=await Promise.all(ids.map(id=>reserveOperation(env.DB,actor,id)));
    expect(locked.filter(Boolean)).toHaveLength(1);
    const id=ids[locked.indexOf(true)];
    await finishOperation(env.DB,actor,id);
    expect(await reserveOperation(env.DB,actor,id)).toBe(false);
    expect(await reserveOperation(env.DB,actor,"a4")).toBe(true);
  }finally{sqlite.close();}
});


it("returns only revalidated evidence when the model cites a fabricated quote",async()=>{
  const db=fixture(false),{env,sqlite}=db;
  try{
    vi.stubGlobal("fetch",vi.fn(async (_url:string,init:RequestInit)=>{
      const response = await mockResponse(init).json() as {output:{content:{text:string}[]}[]};
      const content = response.output[0].content[0];
      const answer = JSON.parse(content.text);
      answer.claims[0].refs[0].quote = "Conteúdo que não consta da referência.";
      content.text=JSON.stringify(answer);
      return Response.json(response);
    }));
    const token=await createSession(env,"user-a");
    const result=await payload(await invoke(db,token,"/ask",ask((await options(db,token)).revision)),200);
    expect(result).toMatchObject({status:"evidence_only",reason:"unverified_analysis",references:[{excerpt:quote}]});
    expect(result).not.toHaveProperty("result");
    expect(sqlite.prepare("SELECT state,reason FROM ai_core_runs").get()).toEqual({state:"settled",reason:"unverified_reference"});
  }finally{vi.unstubAllGlobals();sqlite.close();}
});
