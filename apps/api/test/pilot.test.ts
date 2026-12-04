import {expect,it,vi} from "vitest";
import {createSession} from "../src/auth";
import app from "../src/index";
import {evaluate} from "../src/pilot/metrics";
import type {CollectionMessage} from "../src/types";
import {testDatabase} from "./database";

const origin="http://127.0.0.1:8825";
const day=86400000;
function fixture(){
  const db=testDatabase(),now=Date.now(),start=now-8*day;
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,PILOT_PREVIEW_ENABLED:"true",COLLECTION_ENABLED:"false",SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"pilot-only-test-counter-secret-0123456789"});
  db.sqlite.exec("INSERT INTO users(id,tenant_id,name,email,password_hash,role) VALUES "+
    "('reviewer','a','Revisor','reviewer@example.invalid','unused','director'),"+
    "('other','b','Administrador','other@example.invalid','unused','platform_admin');");
  db.sqlite.prepare("INSERT INTO pilot_plans VALUES ('qa',?,1,30,3,40000,220000,'reconciliacao','aprovacao')").run(start);
  db.sqlite.exec("INSERT INTO pilot_tenants VALUES ('qa','a','ADT',40000),('qa','b','ADP',40000);"+
    "INSERT INTO pilot_areas VALUES ('qa','a','ADT','2211001','escopo-urbano'),('qa','b','ADP','2208007','escopo-picos');");
  const grant=db.sqlite.prepare("INSERT INTO atlas_service_grants VALUES (?,?,?,?,?,0,'escopo')");
  for(const [tenant,user,city] of [["a","user-a","2211001"],["a","reviewer","2211001"],["b","other","2208007"]])
    grant.run(tenant,user,city,start,now+day);
  return {...db,start,now};
}

it("isolates preview, historical visibility, object scope and finance across sessions",async()=>{
  const {env,sqlite,now}=fixture();
  try{
    sqlite.exec("INSERT INTO cases(id,tenant_id,title,category,severity,municipality_code,created_at) VALUES "+
      "('verified','a','Caso sintético','Falta de água','P2','2211001',datetime('now','-6 days')),"+
      "('unknown','a','Sem área validada','Falta de água','P2','2211001',datetime('now','-6 days'));"+
      "INSERT INTO pilot_case_scope VALUES ('qa','a','verified','2211001','verified','escopo'); "+
      "INSERT INTO pilot_costs VALUES ('qa','a','r1','realized',1200,'extrato');");
    sqlite.prepare("INSERT INTO pilot_measurements VALUES ('qa','a','2211001',1,'coverage','',1,'v1','amostra','user-a','reviewer',?,?)")
      .run(now-1000,JSON.stringify({numerator:19,denominator:20,exclusions:[],sampleRef:"r1"}));
    const a=await createSession(env,"user-a"),b=await createSession(env,"other"),lead=await createSession(env,"reviewer");
    const get=(path:string,cookie?:string,method="GET",base=origin)=>app.fetch(new Request(base+"/api/pilot/"+path,{
      method,headers:cookie?{Cookie:"observa_session="+cookie,Origin:origin,"CF-Connecting-IP":"127.0.0.1"}:{}
    }),env);
    const urban="weekly?plan=qa&city=2211001",picos="weekly?plan=qa&city=2208007";
    expect((await get("areas")).status).toBe(401);
    expect((await get(picos,a)).status).toBe(404);
    expect((await get(urban,b)).status).toBe(404);
    expect((await get("areas",a,"POST")).status).toBe(405);
    expect((await get("areas",a,"GET","http://localhost:8825")).status).toBe(404);
    const response=await get(urban,a);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({cases:[{status:"verified",count:1}],finance:null,items:[{status:"pass"}],synthetic:true,operationsEnabled:false});
    expect(await (await get(urban,lead)).json()).toMatchObject({finance:{realized:1200,committed:null,uncertain:null}});
    expect(await (await get(picos,b)).json()).toMatchObject({finance:{realized:null},cases:[],items:[]});
    sqlite.exec("UPDATE atlas_service_grants SET history_from_ms=unixepoch()*1000 WHERE actor_id='user-a'");
    expect(await (await get(urban,a)).json()).toMatchObject({historicalAccess:false,items:[],cases:null});
    sqlite.exec("UPDATE atlas_service_grants SET expires_at_ms=unixepoch()*1000-1000 WHERE actor_id='user-a'");
    expect((await get(urban,a)).status).toBe(404);
    env.COLLECTION_ENABLED="true";
    expect((await get("areas",b)).status).toBe(404);
    env.COLLECTION_ENABLED="false";
    const ctx={waitUntil:vi.fn()} as unknown as ExecutionContext;
    await app.scheduled({cron:"*/5 * * * *"} as ScheduledController,env,ctx);
    expect(ctx.waitUntil).not.toHaveBeenCalled();
    const batch={retryAll:vi.fn()} as unknown as MessageBatch<CollectionMessage>;
    await app.queue(batch,env);
    expect(batch.retryAll).toHaveBeenCalledWith({delaySeconds:60});
  }finally{sqlite.close();}
});

it("enforces shared reservations, single settlement, territorial scope and radio planning caps",()=>{
  const {sqlite,start}=fixture();
  try{
    const insert=sqlite.prepare("INSERT INTO pilot_costs VALUES ('qa',?,?,?,?, 'comprovante')");
    insert.run("a","a1","committed",20000);
    expect(()=>insert.run("b","b1","unknown",10001)).toThrow("pilot_budget_unavailable");
    insert.run("b","b1","unknown",10000);
    expect(()=>sqlite.exec("INSERT OR REPLACE INTO pilot_costs VALUES ('qa','a','a1','realized',1,'substituição')")).toThrow("pilot_cost_duplicate");
    sqlite.exec("UPDATE pilot_costs SET state='realized',cents=20500 WHERE obligation='a1';");
    expect(sqlite.prepare("SELECT exposure FROM pilot_cost_totals WHERE id='qa'").get()).toMatchObject({exposure:30500});
    expect(()=>insert.run("a","a2","committed",1)).toThrow("pilot_budget_unavailable");
    expect(sqlite.prepare("SELECT count(*) AS n FROM audit_logs WHERE action LIKE 'pilot.cost_%'").get()).toMatchObject({n:3});
    expect(()=>sqlite.exec("INSERT INTO pilot_areas VALUES ('qa','a','ADT','2208007','indevido')")).toThrow();
    const source=sqlite.prepare("INSERT INTO pilot_sources VALUES ('qa','a','2211001',?,'radio','autorização',?,?)");
    source.run("r1",start,start+30*day);
    expect(()=>source.run("r2",start,start+30*day)).toThrow("pilot_source_limit");
    const window=sqlite.prepare("INSERT INTO pilot_radio_windows VALUES ('qa','a','r1',?,?)");
    expect(()=>window.run(1,61)).toThrow();
    for(let d=1;d<=22;d++)window.run(d,60);
    expect(()=>window.run(23,60)).toThrow("pilot_radio_window_limit");
  }finally{sqlite.close();}
});

it("preserves units, percentiles and unavailable samples without implying pilot approval",()=>{
  const base={sampleRef:"amostra-1",exclusions:[]};
  const values=Array.from({length:20},(_,i)=>i+1);
  expect(evaluate("digital_detection",{...base,eligible:20,values},"v1")).toMatchObject({status:"pass",result:{n:20,median:10.5,p95:19}});
  expect(evaluate("digital_detection",{...base,eligible:23,values},"v1").status).toBe("insufficient");
  expect(evaluate("precision",{...base,numerator:24,denominator:30},"v1").status).toBe("fail");
  expect(evaluate("coverage",{...base,numerator:0,denominator:0},"v1")).toMatchObject({status:"insufficient",result:{value:null}});
  expect(evaluate("radio_wer",{...base,numerator:1400,denominator:1000},"v1")).toMatchObject({status:"fail",result:{value:1.4}});
});
