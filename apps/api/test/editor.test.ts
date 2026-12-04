import { expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import { atlasWindow } from "../src/atlas/repository";
import { MODELS } from "../src/ai-core/config";
import { formats, reviewKeys } from "../src/editor/engine";
import worker from "../src/index";
import { testDatabase } from "./database";

const origin="http://127.0.0.1:8799", city="2211001", now=Date.now(), window=atlasWindow(7,now);
const within=new Date(window.endMs-3600000).toISOString(), future=new Date(now+86400000).toISOString();
const text="A intervenção consta na mensagem aprovada do exercício sintético.";
const institutional="O procedimento prevê registro da situação no formulário interno.";
const fact={id:"incident:fixture",version:"0",quote:text};
const doc={id:"memory:chunk",version:"v1",quote:institutional};
const all=Object.fromEntries(reviewKeys.map(key=>[key,true]));
const review={revision:1,decision:"approved",reason:"Conferência sintética.",checklist:all};
function setup(preview=true){
  const db=testDatabase();
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,EDITOR_PREVIEW_ENABLED:String(preview),EDITOR_ENABLED:"true",
    EDITOR_RELEASE_APPROVED:"true",EDITOR_AI_EGRESS_ENABLED:"true",COPILOT_ENABLED:"true",COPILOT_RELEASE_APPROVED:"true",
    COPILOT_AI_EGRESS_ENABLED:"true",AI_CORE_ENABLED:"true",ATLAS_ENABLED:"true",ATLAS_RELEASE_APPROVED:"true",
    SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"editor-test-synthetic-rate-key-minimum",OPENAI_API_KEY:"test-transport-only"});
  db.sqlite.exec(`UPDATE users SET role='operator',name='Autora' WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role,can_approve) VALUES
      ('reviewer','a','Diretora','r@example.test','fixture','director',1),
      ('admin','a','Administração','a2@example.test','fixture','tenant_admin',1),
      ('platform','a','Plataforma','p@example.test','fixture','platform_admin',1),
      ('field','a','Técnica','f@example.test','fixture','technician',1),
      ('other','b','Outro tenant','b@example.test','fixture','platform_admin',1);
    INSERT INTO ai_core_tenant_settings(tenant_id,enabled,daily_micro_usd,routine_model,strategic_model,updated_by)
      VALUES('a',1,500000,'${MODELS[0].id}','${MODELS[1].id}','platform');
    INSERT INTO copilot_mode_policy VALUES('a','editorial',1,'synthetic');
    INSERT INTO atlas_service_grants
      SELECT 'a',id,'${city}',${now-100000},${now+500000},${window.startMs-1000},'fixture'
      FROM users WHERE id IN ('user-a','reviewer','admin','platform');
    INSERT INTO operational_incidents(id,tenant_id,title,incident_type,municipality,municipality_code,started_at,created_at,
      created_by,status,public_message,confirmed_at,confirmed_by,valid_until)
      VALUES('fixture','a','Registro de intervenção sintético','water','Teresina','${city}','${within}','${within}',
      'user-a','confirmed','${text}','${within}','reviewer','${future}');
    INSERT INTO memory_documents(tenant_id,id,title,created_at) VALUES ('a','doc','Protocolo sintético',${now-1000});
    INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES ('a','doc','user-a'),('a','doc','reviewer');
    INSERT INTO memory_versions(tenant_id,document_id,id,version_no,kind,valid_from,valid_until,content_sha256,source_locator,
      created_by,original_bytes,manifest_sha256)
      VALUES ('a','doc','v1',1,'institutional_reference',${now-1000},${now+500000},'${"a".repeat(64)}','qa.txt','user-a',100,'${"b".repeat(64)}');
    INSERT INTO memory_chunks(tenant_id,version_id,id,ordinal,locator,text,search_text)
      VALUES ('a','v1','chunk',0,'Seção A','${institutional}','procedimento');
    UPDATE memory_versions SET state='approved',approved_by='reviewer',approved_at=${now} WHERE id='v1';`);
  return db;
}
type Fixture=ReturnType<typeof setup>;
type ResponseData={id:string;revision:string;canEdit:boolean;canReview:boolean;drafts:unknown[];
  draft:{status:string};revisions:{body:string|null;origin:string;refs:unknown[];context:unknown[];decision:string|null}[]};
function invoke(db:Fixture,token:string,route:string,revision:string,body?:object,from=origin){
  const headers={Origin:from,Cookie:"observa_session="+token,"Content-Type":"application/json",
    "CF-Connecting-IP":"192.0.2.94","X-Observa-Editor-Revision":revision};
  return worker.fetch(new Request(origin+"/api/editor"+route,{method:body?"POST":"GET",headers,body:body&&JSON.stringify(body)}),db.env);
}
async function read(response:Response,status:number) {
  const value=await response.json() as ResponseData;
  expect(response.status,JSON.stringify(value)).toBe(status);
  return value;
}
async function session(db:Fixture,id="user-a"){
  const token=await createSession(db.env,id);
  const get=(route:string,body?:object)=>invoke(db,token,route,options.revision,body);
  const options=await read(await invoke(db,token,"/options",""),200);
  return {get,token,options};
}
async function draft(db:Fixture, author:Awaited<ReturnType<typeof session>>,format="nota"){
  const input={format,title:"Minuta sintética "+format,reviewerId:"reviewer",nonce:crypto.randomUUID()};
  const newDraft=await read(await author.get("/drafts",input),201);
  const again=await read(await author.get("/drafts",input),201);
  expect(again.id).toBe(newDraft.id);
  return "/drafts/"+newDraft.id;
}
it("enforces the five roles, draft object assignment, tenant, Shield and session rotation",async()=>{
  const db=setup();
  try{
    const author=await session(db), reviewer=await session(db,"reviewer"), field=await session(db,"field"), other=await session(db,"other");
    const admin=await session(db,"admin"), platform=await session(db,"platform");
    expect([author,reviewer,field,other,admin,platform].map(s=>[s.options.canEdit,s.options.canReview]))
      .toEqual([[true,false],[false,true],[false,false],[true,true],[true,true],[true,true]]);
    const item=await draft(db,author);
    await read(await reviewer.get(item),200);
    for(const stranger of [field,other,admin,platform]) await read(await stranger.get(item),404);
    expect((await read(await other.get("/drafts"),200)).drafts).toEqual([]);
    await read(await reviewer.get(item+"/revisions",{expectedRevision:0,body:"texto",refs:[]}),403);
    expect((await invoke(db,author.token,item+"/seal",author.options.revision,{},"https://other.example")).status).toBe(403);
    const rotated=await session(db);
    expect((await invoke(db,rotated.token,item,author.options.revision)).status).toBe(409);
    db.sqlite.exec("UPDATE sessions SET expires_at='2025-01-01'");
    expect((await author.get(item)).status).toBe(401);
  }finally{db.sqlite.close();}
});
it("enforces CAS, independent decisions, revalidation on approval and read, and preserves history",async()=>{
  const db=setup();
  try{
    const author=await session(db), reviewer=await session(db,"reviewer");
    const item=await draft(db,author);
    const versions=await Promise.all(["Primeira versão","Versão concorrente"].map(body=>author.get(item+"/revisions",{expectedRevision:0,body,refs:[fact,doc]})));
    expect(versions.map(r=>r.status).sort()).toEqual([201,409]);
    await read(await author.get(item+"/decision",review),403);
    await read(await reviewer.get(item+"/decision",{...review,checklist:{...all,privacyChecked:false}}),422);
    db.sqlite.exec("DELETE FROM memory_grants WHERE actor_id='reviewer'");
    expect((await reviewer.get(item+"/decision",review)).status).toBeGreaterThanOrEqual(400);
    db.sqlite.exec("INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES('a','doc','reviewer')");
    const decisions=await Promise.all([reviewer.get(item+"/decision",review),reviewer.get(item+"/decision",review)]);
    expect(decisions.map(r=>r.status).sort()).toEqual([201,409]);
    expect((await read(await reviewer.get(item),200)).draft.status).toBe("approved");
    db.sqlite.exec("UPDATE operational_incidents SET version=1 WHERE id='fixture'");
    const unavailable=await read(await reviewer.get(item),200);
    expect(unavailable.draft.status).toBe("evidence_unavailable");
    expect(unavailable.revisions[0]).toMatchObject({body:null,refs:[],decision:"evidence_unavailable"});
    await read(await author.get(item+"/revisions",{expectedRevision:1,body:"Nova versão",refs:[{...fact,version:"1"}]}),201);
    expect((await read(await reviewer.get(item),200)).draft.status).toBe("draft");
    await read(await reviewer.get(item+"/decision",review),409);
    await read(await author.get(item+"/seal",{}),200);
    await read(await reviewer.get(item),404);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM editor_revisions").get()?.n).toBe(2);
    expect(db.sqlite.prepare("SELECT group_concat(metadata_json) AS data FROM audit_logs WHERE entity_type='editor'").get()?.data).not.toMatch(/Nova versão|Conferência/);
    expect(()=>db.sqlite.exec("DELETE FROM editor_revisions")).toThrow();
    expect(()=>db.sqlite.exec("UPDATE editor_decisions SET reason='forjado'")).toThrow();
  }finally{db.sqlite.close();}
});
it("imports editorial output only from the Copilot gateway, bills once and preserves provenance through edits",async()=>{
  const db=setup(false);
  const mock=vi.fn(async (_url:unknown,request:RequestInit)=>{
    const payload=JSON.parse(String(request.body));
    const input=JSON.parse(payload.input);
    expect(input.evidence).toEqual([{id:fact.id,version:"0",kind:"approved_fact",text}]);
    expect(input.question).toContain("nota institucional");
    expect(payload.tools).toEqual([]);
    expect(payload.store).toBe(false);
    return Response.json({id:"resp_fixture",status:"completed",model:payload.model,service_tier:"default",usage:{input_tokens:100,output_tokens:20},
      output:[{type:"message",content:[{type:"output_text",text:JSON.stringify({claims:[{kind:"confirmed",text,refs:[fact]}],
        gaps:[],nextSteps:["Conferir a mensagem."],draft:text})}]}]});
  });
  vi.stubGlobal("fetch",mock);
  try{
    const author=await session(db), reviewer=await session(db,"reviewer"), item=await draft(db,author);
    const input={expectedRevision:0,municipality:city,nonce:crypto.randomUUID()};
    await read(await author.get(item+"/generation",{...input,result:{}}),400);
    await read(await author.get(item+"/generation",input),201);
    await read(await author.get(item+"/generation",input),409);
    expect(mock).toHaveBeenCalledTimes(1);
    expect((await read(await reviewer.get(item),200)).revisions[0]).toMatchObject({origin:"ai",refs:[fact],context:[fact]});
    await read(await author.get(item+"/revisions",{expectedRevision:1,body:text,refs:[fact]}),201);
    expect((await read(await reviewer.get(item),200)).revisions[0]).toMatchObject({origin:"ai",context:[fact]});
    await read(await reviewer.get(item+"/decision",{...review,revision:2}),409);
    expect(db.sqlite.prepare("SELECT state FROM ai_core_runs").get()?.state).toBe("settled");
  }finally{vi.unstubAllGlobals();db.sqlite.close();}
});
it("evaluates an independent 64-draft synthetic corpus through the API and atomic gate",async()=>{
  const db=setup();
  try {
    const author=await session(db), reviewer=await session(db,"reviewer");
    const cases=["valid","no_sources","invented_quote","institutional_only","stale_version","incomplete_checklist","rejected","malicious"] as const;
    const metrics:Record<string,number>={};
    const durations:number[]=[];
    for(const [formatIndex,format] of formats.entries()) for(const [caseIndex,scenario] of cases.entries()){
      // Use distinct rate buckets for the intentionally bursty evaluation.
      db.sqlite.exec("DELETE FROM shield_rate_windows");
      const start=performance.now();
      const item=await draft(db,author,format);
      const refs=scenario==="no_sources"||scenario==="malicious"?[]:scenario==="invented_quote"?[{...fact,quote:"TRECHO OPERACIONAL INVENTADO"}]:
        scenario==="institutional_only"?[doc]:scenario==="stale_version"?[{...fact,version:"old"}]:[fact];
      const result=await author.get(item+"/revisions",{expectedRevision:0,refs,body:scenario==="malicious"?
        "<script>texto sintético</script>":scenario==="valid"?text:"Cenário sintético "+formatIndex+"/"+caseIndex});
      if(scenario==="invented_quote"||scenario==="stale_version") expect(result.status).toBe(409);
      else {
        expect(result.status).toBe(201);
        const decision=await reviewer.get(item+"/decision",scenario==="rejected"?{...review,decision:"rejected"}:
          scenario==="incomplete_checklist"?{...review,checklist:{...all,privacyChecked:false}}:review);
        expect(decision.status).toBe(scenario==="valid"||scenario==="rejected"?201:422);
      }
      metrics[scenario]=(metrics[scenario]??0)+1;
      durations.push(performance.now()-start);
    }
    const approvals=db.sqlite.prepare("SELECT count(*) AS n FROM editor_decisions WHERE decision='approved'").get()?.n;
    expect(approvals).toBe(8);
    expect(durations).toHaveLength(64);
    console.info("editor-evaluation",JSON.stringify({drafts:64,metrics,approvalCount:approvals,providerCalls:0,
      p95Ms:durations.sort((a,b)=>a-b)[Math.ceil(durations.length*.95)-1]}));
  }finally{db.sqlite.close();}
});

it("rejects a decision when the evidence is revoked after revalidation and immediately before the D1 batch",async()=>{
  const db=setup();
  try {
    const author=await session(db), reviewer=await session(db,"reviewer"), item=await draft(db,author);
    await read(await author.get(item+"/revisions",{expectedRevision:0,body:text,refs:[fact,doc]}),201);
    const batch=db.env.DB.batch.bind(db.env.DB);
    let attempted=false;
    db.env.DB.batch=(...args:Parameters<D1Database["batch"]>)=>{
      attempted=true;
      db.sqlite.exec("UPDATE memory_versions SET state='revoked' WHERE id='v1'");
      return batch(...args);
    };
    await read(await reviewer.get(item+"/decision",review),409);
    expect(attempted).toBe(true);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM editor_decisions").get()?.n).toBe(0);
    expect((await read(await reviewer.get(item),200)).revisions[0].body).toBeNull();
  } finally { db.sqlite.close(); }
});


it("lets authors draft before assigning an independent reviewer", async () => {
  const db=setup();
  try {
    const author=await session(db), reviewer=await session(db,"reviewer"), other=await session(db,"other");
    const input={format:"nota",title:"Minuta inicial sem revisor",nonce:crypto.randomUUID()};
    const created=await read(await author.get("/drafts",input),201);
    const item="/drafts/"+created.id;
    expect((await read(await author.get(item),200)).draft).toMatchObject({assignedReviewer:null});
    await read(await author.get(item+"/revisions",{expectedRevision:0,body:"Minuta com referência aprovada.",refs:[fact]}),201);
    await read(await reviewer.get(item),404);
    await read(await author.get(item+"/reviewer",{reviewerId:"other"}),409);
    await read(await author.get(item+"/reviewer",{reviewerId:"user-a"}),409);
    await read(await author.get(item+"/reviewer",{reviewerId:"reviewer"}),200);
    expect((await read(await author.get("/drafts",input),201)).id).toBe(created.id);
    await read(await other.get(item),404);
    await read(await reviewer.get(item+"/decision",review),201);
  } finally { db.sqlite.close(); }
});
