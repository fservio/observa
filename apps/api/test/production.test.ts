import {claimMeteredDispatch} from "../src/finops/dispatch";
import {getAISettings,resolveAIEnv,saveAISettings} from "../src/ai-settings";
import {expect,it,vi} from "vitest";
import {createSession} from "../src/auth";
import app from "../src/index";
import {memoryEgress} from "../src/memory/routes";
import {radarExecutionAllowed} from "../src/radar/gateway";
import {testDatabase} from "./database";

const origin="https://observa.example.invalid";
const flags={
  APP_ENV:"production",WEB_ORIGIN:origin,SHIELD_CLOUDFLARE_INGRESS:"true",PRODUCTION_INTERNAL_ENABLED:"true",
  SHIELD_RATE_SECRET:"isolated-production-tests-only-0123456789",COLLECTION_ENABLED:"false",
  NEXUS_ENABLED:"true",ATLAS_ENABLED:"true",ATLAS_RELEASE_APPROVED:"true",MEMORY_ENABLED:"true",
  MEMORY_RELEASE_APPROVED:"true",MEMORY_AI_EGRESS_ENABLED:"true",RADAR_ENABLED:"true",RADAR_RELEASE_APPROVED:"true",
  RADAR_DISCOVERY_ENABLED:"true",RESPONSE_ENABLED:"true",RESPONSE_RELEASE_APPROVED:"true",RESPONSE_WRITE_ENABLED:"true",
  EDITOR_ENABLED:"true",EDITOR_RELEASE_APPROVED:"true",EDITOR_AI_EGRESS_ENABLED:"true",
  INSTITUTIONAL_ENABLED:"true",INSTITUTIONAL_RELEASE_APPROVED:"true",INSTITUTIONAL_WRITE_ENABLED:"true",
  FORECAST_ENABLED:"true",FORECAST_SHADOW_ENABLED:"true",
};
const catalog="/api/atlas/overview";

it("releases internal operations in production and keeps egress, object permissions and critical writes gated",async()=>{
  const {env,sqlite}=testDatabase();
  Object.assign(env,flags);
  const provider=vi.fn(()=>{throw new Error("External provider reached");});
  vi.stubGlobal("fetch",provider);
  try{
    sqlite.exec("INSERT INTO users(id,tenant_id,name,email,password_hash,role) VALUES"+
      "('a-admin','a','Admin','a-admin@example.invalid','unused','platform_admin'),"+
      "('b-admin','b','Another Admin','b-admin@example.invalid','unused','platform_admin');"+
      "INSERT INTO sources(id,tenant_id,type,name) VALUES ('a-source','a','rss','Fonte A'),('b-source','b','rss','Fonte Exclusiva B');");
    const cookie=await createSession(env,"a-admin"),other=await createSession(env,"b-admin"),tech=await createSession(env,"user-a");
    const request=(path:string,token:string|undefined=cookie,method="GET",payload?:unknown)=>app.fetch(new Request(origin+path,{
      method,headers:{"CF-Connecting-IP":"127.0.0.1",Origin:origin,Cookie:token?"observa_session="+token:"",
        ...(payload?{"Content-Type":"application/json"}:{})},body:payload?JSON.stringify(payload):undefined,
    }),env);
    const me=await request("/api/auth/me");
    expect(await me.json()).toMatchObject({user:{nexusAvailable:true,atlasAvailable:true,memoryAvailable:true,radarAvailable:true,
      responseAvailable:true,editorAvailable:true,institutionalAvailable:true,forecastAvailable:true,aiCoreAvailable:false}});
    const atlas=await request(catalog);
    expect(atlas.status).toBe(200);
    expect(atlas.headers.get("cache-control")).toBe("no-store");
    expect(await (await request("/api/atlas/municipalities/2211001")).json())
      .toMatchObject({operationalAvailable:false,events:null});
    expect((await request("/api/nexus/analysis",cookie,"POST",{days:2,expectedUser:"a-admin",expectedTenant:"a"})).status).toBe(200);
    expect((await request("/api/nexus/analysis",tech,"POST",{days:2,expectedUser:"user-a",expectedTenant:"a"})).status).toBe(403);
    expect((await request("/api/nexus/analysis",other,"POST",{days:2,expectedUser:"a-admin",expectedTenant:"a"})).status).toBe(403);
    for(const route of ["/api/memory/documents","/api/response/rooms","/api/editor/options","/api/institutional/cities","/api/forecast/options"])
      expect((await request(route)).status,route).toBe(200);
    expect(await (await request("/api/forecast/options")).json()).toEqual({options:[]});
    env.RESPONSE_WRITE_ENABLED="false";
    expect(await (await request("/api/response/rooms")).json()).toMatchObject({rooms:[],writable:false});
    env.RESPONSE_WRITE_ENABLED="true";
    expect(await (await request("/api/response/rooms")).json()).toMatchObject({rooms:[],writable:true});
    expect(await (await request("/api/pilot/areas")).json()).toMatchObject({areas:[],synthetic:false});
    expect((await request("/api/pilot/areas",tech)).status).toBe(404);
    expect((await request("/api/voice/overview")).status).toBe(404);
    Object.assign(env,{AI_CORE_ENABLED:"true",VOICE_ENABLED:"true",VOICE_RELEASE_APPROVED:"true",VOICE_AI_EGRESS_ENABLED:"true",
      VOICE_MODEL:"gpt-transcribe",VOICE_AUDIO:{},VOICE_QUEUE:{},FINOPS_METERED_EGRESS_ENABLED:"true"});
    expect(await (await request("/api/voice/overview")).json()).toMatchObject({sources:[],recordings:[],egressAvailable:true});
    expect((await request("/api/radio/overview")).status).toBe(404);
    expect((await request("/api/voice/sources",cookie,"POST",{publicBroadcast:false})).status).toBe(403);
    env.FINOPS_METERED_EGRESS_ENABLED="false";
    expect(await (await request("/api/voice/overview")).json()).toMatchObject({egressAvailable:false});
    const efficiency = await request("/api/operations/efficiency");
    expect(efficiency.status).toBe(200);
    expect(efficiency.headers.get("server-timing")).toMatch(/^worker;dur=[0-9.]+$/u);
    expect(await efficiency.json()).toMatchObject({score:null,inventory:{catalogSources:1,activeSources:1},
      windows:[{days:7,runs:{observed:0}},{days:30,runs:{observed:0}}]});
    expect((await request("/api/operations/efficiency",tech)).status).toBe(403);
    const radar=await request("/api/radar/overview");
    expect(radar.status).toBe(200);
    expect(await radar.json()).toMatchObject({sources:[{id:"a-source"}],schedulingAvailable:false,discoveryAvailable:false});
    expect((await request("/api/radar/queries",cookie,"POST",{municipalityCode:"2211001",topics:["supply"],execute:true})).status).toBe(503);
    expect(memoryEgress(env)).toBe(false);
    expect(radarExecutionAllowed(env)).toBe(false);
    expect((await request("/api/finops/overview",tech)).status).toBe(404);
    expect(await (await request("/api/finops/overview")).json()).toMatchObject({
      services:[],admission:"reconciliation_required",externalProcessingConnected:false,
    });
    expect((await request("/api/customer-success/overview",tech)).status).toBe(404);
    expect(await (await request("/api/customer-success/overview")).json()).toMatchObject({
      metrics:{sources:1,collectionRuns:0},collectionEnabled:false,
    });
    expect((await request("/api/ai/draft",cookie,"POST",{})).status).toBe(400);
    for (const path of ["/api/ai/classify","/api/settings/openai/test"])
      expect((await request(path,cookie,"POST",{})).status).toBe(503);
    expect(provider).not.toHaveBeenCalled();
    env.ATLAS_PREVIEW_ENABLED="true";
    expect((await request(catalog)).status).toBe(404);
    env.ATLAS_PREVIEW_ENABLED="false";
    env.PRODUCTION_INTERNAL_ENABLED="false";
    expect((await request(catalog)).status).toBe(404);
  }finally{vi.unstubAllGlobals();sqlite.close();}
});

it("rejects unpaid admissions without reconciliation and preserves the shared cap across tenants",()=>{
  const {sqlite}=testDatabase(),now=Date.now();
  try{
    const add=sqlite.prepare("INSERT INTO finops_obligations VALUES(?,?,?,?,'reserved','price revision',?)");
    expect(()=>add.run("one","a","openai",1000,now)).toThrow("finops_budget_unavailable");
    sqlite.prepare("INSERT INTO finops_program VALUES('observa',?,?,230000,4900000,'reconciliation','approval')").run(now-500,now+60000);
    sqlite.prepare("INSERT INTO finops_allocations VALUES('a',15000,?,'approval'),('b',95000,?,'approval')").run(now+60000,now+60000);
    add.run("one","a","openai",12000,now);
    expect(()=>add.run("two","b","queues",9000,now)).toThrow("finops_budget_unavailable");
    expect(()=>add.run("three","a","other",4000,now)).toThrow("finops_budget_unavailable");
    expect(()=>add.run("four","b","other",90000,now)).toThrow("finops_budget_unavailable");
    add.run("five","b","transcription",8000,now);
    expect(()=>add.run("five","b","transcription",8000,now)).toThrow("finops_duplicate");
    sqlite.exec("UPDATE finops_obligations SET state='uncertain',evidence='provider_timeout' WHERE id='one'");
    expect(()=>add.run("six","b","storage",100,now)).toThrow("finops_budget_unavailable");
    sqlite.exec("UPDATE finops_obligations SET state='realized',cents=13000,evidence='invoice' WHERE id='one'");
    expect(sqlite.prepare("SELECT * FROM finops_exposure").get()).toMatchObject({total_cents:21000,infrastructure_cents:21000});
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM finops_events").get()).toMatchObject({count:4});
    expect(()=>sqlite.exec("DELETE FROM finops_obligations")).toThrow("finops_immutable");
  }finally{sqlite.close();}
});

it("stores onboarding evidence per tenant, checks revisions, and requires an independent reviewer",async()=>{
  const {env,sqlite}=testDatabase();
  Object.assign(env,flags);
  try{
    sqlite.exec("INSERT INTO users(id,tenant_id,name,email,password_hash,role,can_approve) VALUES "+
      "('author','a','Autor','author@example.invalid','unused','tenant_admin',1),"+
      "('reviewer','a','Revisor','reviewer@example.invalid','unused','director',1),"+
      "('outside','b','Outro','outside@example.invalid','unused','tenant_admin',1)");
    const author=await createSession(env,"author"),reviewer=await createSession(env,"reviewer"),outside=await createSession(env,"outside");
    const base="/api/customer-success/onboarding";
    const query=(session:string,suffix="",body?:object)=>app.fetch(new Request(origin+base+suffix,{
      method:body?"POST":"GET",headers:{"CF-Connecting-IP":"127.0.0.1",Origin:origin,Cookie:"observa_session="+session,
        "Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,
    }),env);
    const write={action:"submit",revision:0,reference:"QA-G12-TRAINING"};
    const attempts=await Promise.all([query(author,"/training",write),query(author,"/training",write)]);
    expect(attempts.map(row=>row.status).sort()).toEqual([201,409]);
    expect((await query(author,"/training",{action:"accept",revision:1})).status).toBe(409);
    expect((await query(outside,"/training",{action:"accept",revision:1})).status).toBe(409);
    expect((await query(reviewer,"/training",{action:"accept",revision:1})).status).toBe(201);
    expect(await (await query(outside)).json()).toMatchObject({records:[],releaseAuthorized:false});
    expect(await (await query(author)).json()).toMatchObject({records:[{revision:2,state:"accepted"}],releaseAuthorized:false});
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type='onboarding'").get()).toMatchObject({n:2});
    expect(()=>sqlite.exec("DELETE FROM onboarding_evidence")).toThrow("onboarding_append_only");
  }finally{sqlite.close();}
});

it("atomically links metered producer reservations and retains uncertain exposure until reconciliation",()=>{
  const {sqlite}=testDatabase(),now=Date.now();
  try{
    sqlite.exec("UPDATE users SET role='platform_admin' WHERE id='user-a'");
    sqlite.prepare("INSERT INTO finops_meter_policy VALUES ('a','openai',600,'approved-fx',?)").run(now+30000);
    const submit=sqlite.prepare("INSERT INTO ai_core_runs(tenant_id,request_id,actor_id,day,reserved_micro_usd,charged_micro_usd,model,task,price_version,policy_version,state) "+
      "VALUES('a',?,'user-a',date('now'),1000000,1000000,'model','briefing','quote','policy','reserved')");
    expect(()=>submit.run("blocked")).toThrow("finops_budget_unavailable");
    expect(sqlite.prepare("SELECT count(*) AS n FROM ai_core_runs").get()).toMatchObject({n:0});
    sqlite.prepare("INSERT INTO finops_program VALUES('observa',?,?,240000,240000,'reconciliation','approval')").run(now-500,now+30000);
    sqlite.prepare("INSERT INTO finops_allocations VALUES('a',10000,?,'approval')").run(now+30000);
    submit.run("quoted");
    sqlite.exec("UPDATE ai_core_runs SET state='settled',charged_micro_usd=0 WHERE request_id='quoted'");
    expect(sqlite.prepare("SELECT cents,state FROM finops_obligations").get()).toMatchObject({cents:600,state:"uncertain"});
    sqlite.exec("UPDATE finops_meter_policy SET cents_per_usd=700");
    sqlite.exec("UPDATE ai_core_runs SET state='reconciled',charged_micro_usd=500000,provider_reference='invoice-identifier' WHERE request_id='quoted'");
    expect(sqlite.prepare("SELECT cents,state FROM finops_obligations").get()).toMatchObject({cents:300,state:"realized"});
  }finally{sqlite.close();}
});

it("fails closed without a production reservation and consumes each metered hold at most once",async()=>{
  const {env,sqlite}=testDatabase(),now=Date.now();
  Object.assign(env,flags,{OPENAI_API_KEY:"fixture_global"});
  try{
    expect(await getAISettings(env,"a")).toMatchObject({configured:false,credentialSource:"none"});
    expect((await resolveAIEnv(env,"a")).OPENAI_API_KEY).toBeUndefined();
    await expect(claimMeteredDispatch(env,"a","openai","fixture")).rejects.toMatchObject({status:503});
    env.FINOPS_METERED_EGRESS_ENABLED="true";
    await expect(claimMeteredDispatch(env,"a","openai","fixture")).rejects.toMatchObject({status:503});
    sqlite.prepare("INSERT INTO finops_program VALUES('observa',?,?,249000,249000,'qa','qa')").run(now-2000,now+60000);
    sqlite.prepare("INSERT INTO finops_allocations VALUES('a',1000,?,'qa')").run(now+60000);
    sqlite.prepare("INSERT INTO finops_meter_policy VALUES('a','openai',600,'original-rate',?)").run(now+60000);
    sqlite.exec("INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version) "+
      "VALUES ('a','openai','one',500000,600,'original-rate','quote'),('a','openai','two',500000,600,'original-rate','quote')");
    await expect(claimMeteredDispatch(env,"b","openai","one")).rejects.toMatchObject({status:503});
    await expect(claimMeteredDispatch(env,"a","embedding","one")).rejects.toMatchObject({status:503});
    const double=await Promise.allSettled([
      claimMeteredDispatch(env,"a","openai","one"),claimMeteredDispatch(env,"a","openai","one"),
    ]);
    expect(double.map(x=>x.status).sort()).toEqual(["fulfilled","rejected"]);
    sqlite.exec("UPDATE finops_meter_policy SET rate_reference='replaced-rate'");
    await expect(claimMeteredDispatch(env,"a","openai","two")).rejects.toMatchObject({status:503});
    expect(sqlite.prepare("SELECT count(*) AS n FROM finops_meter_dispatches").get()).toMatchObject({n:1});
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM finops_obligations WHERE state='reserved'").get()).toMatchObject({n:2});
  }finally{sqlite.close();}
});

it("checks the encrypted tenant credential through model metadata only",async()=>{
  const {env,sqlite}=testDatabase();
  Object.assign(env,flags,{OPENAI_MODEL:"gpt-6.1-terra"});
  sqlite.exec("UPDATE users SET role='tenant_admin' WHERE id='user-a'");
  try{
    await saveAISettings(env,"a","user-a",{model:"gpt-6.1-terra",enabled:true,apiKey:"qa-tenant-key"});
    const transport=vi.fn(async (url:URL|string|Request,init?:RequestInit)=>{
      expect(url).toBe("https://api.openai.com/v1/models");
      expect(init?.method).toBe("GET");
      expect(init?.body).toBeUndefined();
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer qa-tenant-key");
      return Response.json({data:[{id:"gpt-6.1-terra"},{id:"gpt-transcribe"},{id:"private-ft-model"}]});
    });
    vi.stubGlobal("fetch",transport);
    const session=await createSession(env,"user-a");
    const request=new Request(origin+"/api/settings/openai/test",{method:"POST",headers:{Origin:origin,
      "CF-Connecting-IP":"127.0.0.1",Cookie:"observa_session="+session,"Content-Type":"application/json"},body:"{}"});
    const response=await app.fetch(request,env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok:true,mode:"catalog",model:"gpt-6.1-terra",selectedAvailable:true,
      availableModels:["gpt-6.1-terra","gpt-transcribe"]});
    expect(transport).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM ai_runs").get()).toMatchObject({n:0});
  }finally{vi.unstubAllGlobals();sqlite.close();}
});
