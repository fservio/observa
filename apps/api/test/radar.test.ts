import { expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import worker from "../src/index";
import { dispatchJobs, executeJob } from "../src/jobs";
import { callGateway, radarExecutionAllowed, verifiedPolicy } from "../src/radar/gateway";
import { scheduleRadarTenant } from "../src/radar/scheduler";
import type { CollectionMessage } from "../src/types";
import { testDatabase } from "./database";

const origin = "https://obs.example.test";
const headers = { "X-Radar-Access-Policy": verifiedPolicy };
function fixture() {
  const db = testDatabase(), { env, sqlite } = db;
  Object.assign(env,{APP_ENV:"staging",WEB_ORIGIN:origin,RADAR_PREVIEW_ENABLED:"true",
    COLLECTION_ENABLED:"false",SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"synthetic-radar-key-at-least-32-bytes"});
  sqlite.exec(`
    UPDATE users SET role='tenant_admin' WHERE id='user-a';
    INSERT INTO users (id,tenant_id,name,email,password_hash,role) VALUES ('user-b','b','User B','b@example.test','fixture','tenant_admin');
    INSERT INTO sources (id,tenant_id,type,name,provider,base_url,municipality,last_collected_at,status) VALUES
      ('source-a','a','rss','Fonte sintética A','rss','https://boletim-radar.com.br/feed','Teresina',NULL,'active'),
      ('source-b','b','rss','Fonte sintética B','rss','https://boletim-radar.com.br/feed-b','Teresina',CURRENT_TIMESTAMP,'active'),
      ('source-stale','a','rss','Fonte desatualizada','rss','https://arquivo-radar.com.br/feed','Teresina',datetime('now','-2 days'),'active');
    INSERT INTO radar_source_policy (tenant_id,source_id,municipality_code,approved_host,approval_reference,base_minutes,estimated_micros,enabled) VALUES
      ('a','source-a','2211001','boletim-radar.com.br','fixture-a',15,500,1),
      ('b','source-b','2211001','boletim-radar.com.br','fixture-b',15,500,1);
    INSERT INTO radar_budget VALUES ('a',500),('b',500);
    INSERT INTO monitoring_terms (id,tenant_id,term,channels_json) VALUES ('term-a','a','falta de água','["all"]');
    INSERT INTO radar_candidates (id,tenant_id,domain,url,title,provider,topic,discovery_query,municipality_code)
      VALUES ('candidate-a','a','boletim-radar.com.br','https://boletim-radar.com.br/','Candidata sintética A','verified_search','supply','termo público','2211001');
  `);
  return db;
}
function activated(db: ReturnType<typeof fixture>, transport: ReturnType<typeof vi.fn>) {
  Object.assign(db.env,{ COLLECTION_ENABLED:"true",RADAR_ENABLED:"true",RADAR_RELEASE_APPROVED:"true",
    RADAR_EGRESS:{ fetch:transport } });
}
function send(db: ReturnType<typeof fixture>, cookie: string, path: string, verb = "GET", body?: unknown) {
  return worker.fetch(new Request(origin+path,{ method:verb, headers:{Origin:origin,Cookie:"observa_session="+cookie,
    "Content-Type":"application/json","CF-Connecting-IP":"192.0.2.11"},body:body===undefined ? undefined : JSON.stringify(body) }),db.env);
}

it("exposes only authorized staging review and joins expected municipal sources within their tenant", async () => {
  const db=fixture(), {env,sqlite}=db;
  try {
    const token=await createSession(env,"user-a"), other=await createSession(env,"user-b");
    const root="/api/radar";
    for (const [role, expected] of [["platform_admin",200],["tenant_admin",200],["technician",200],["operator",404],["director",404]] as const) {
      sqlite.prepare("UPDATE users SET role=? WHERE id='user-a'").run(role);
      expect((await send(db,token,root+"/overview")).status).toBe(expected);
    }
    sqlite.exec("UPDATE users SET role='tenant_admin' WHERE id='user-a'");
    const invalid=await send(db,token,root+"/queries","POST",{municipalityCode:"2299999",topics:["supply"]});
    expect(invalid.status).toBe(404);
    const query=await send(db,token,root+"/queries","POST",{municipalityCode:"2211001",topics:["supply","quality"]});
    expect(await query.json()).toMatchObject({queries:[expect.stringContaining("Teresina"),expect.stringContaining("Teresina"),...Array(5).fill(expect.any(String))]});
    expect((await send(db,other,root+"/candidates/candidate-a","PATCH",{decision:"approved",note:"Revisão sintética"})).status).toBe(404);
    expect((await send(db,token,root+"/candidates/candidate-a","PATCH",{decision:"approved",note:"Revisão sintética"})).status).toBe(200);
    const mapping={municipalityCode:"2211001",expected:true};
    expect((await send(db,token,root+"/coverage","PUT",{...mapping,sourceId:"source-b"})).status).toBe(404);
    expect((await send(db,token,root+"/coverage","PUT",{...mapping,sourceId:"source-stale"})).status).toBe(200);
    const state=await (await send(db,token,root+"/overview")).json() as {coverage:{municipalityCode:string;status:string}[];schedulingAvailable:boolean;discoveryAvailable:boolean};
    expect(state.coverage.find(city=>city.municipalityCode==="2211001")?.status).toBe("blind_spot");
    expect(state.coverage.filter(city=>city.status==="unknown")).toHaveLength(223);
    expect(state).toMatchObject({schedulingAvailable:false,discoveryAvailable:false});
    expect(sqlite.prepare("SELECT count(*) AS n FROM sources").get()?.n).toBe(3);
    expect(await scheduleRadarTenant(env,"a")).toBe(0);
    env.APP_ENV="production";
    expect((await send(db,token,root+"/overview")).status).toBe(404);
  } finally { sqlite.close(); }
});

it("reserves atomically, dispatches once on the existing queue and preserves successful empty and dated RSS results",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const pub=new Date(Date.now()-300000).toUTCString();
    const bridge=vi.fn(async () => Response.json({chargedMicros:100,xml:`<rss><channel><item><title>Falta de água</title>
      <link>https://boletim-radar.com.br/materia</link><description>Relato de falta de água.</description><pubDate>${pub}</pubDate>
      </item></channel></rss>`},{headers}));
    activated(db,bridge);
    const deliveries: CollectionMessage[]=[];
    env.COLLECTION_QUEUE={ send:async (value:CollectionMessage)=>{ deliveries.push(value); } } as unknown as EnvQueue;
    const concurrent=await Promise.all(Array.from({length:8},()=>scheduleRadarTenant(env,"a")));
    expect(concurrent.reduce((a,b)=>a+b,0)).toBe(1);
    expect(sqlite.prepare("SELECT charged_micros,state FROM radar_reservations").get()).toEqual({charged_micros:500,state:"reserved"});
    await dispatchJobs(env,"a");
    expect(deliveries).toHaveLength(1);
    await Promise.all([executeJob(env,deliveries[0]),executeJob(env,deliveries[0])]);
    expect(bridge).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare("SELECT municipality,territory,published_at FROM mentions").get()).toEqual({
      municipality:null,territory:null,published_at:new Date(pub).toISOString(),
    });
    expect(sqlite.prepare("SELECT charged_micros,state,request_count FROM radar_reservations").get()).toEqual({
      charged_micros:100,state:"settled",request_count:1,
    });
    sqlite.exec("UPDATE radar_source_policy SET last_attempt_ms=0 WHERE tenant_id='b'");
    bridge.mockResolvedValueOnce(Response.json({chargedMicros:0,xml:"<rss><channel></channel></rss>"},{headers}));
    expect(await scheduleRadarTenant(env,"b")).toBe(1);
    await dispatchJobs(env,"b");
    await executeJob(env,deliveries[1]);
    expect(sqlite.prepare("SELECT last_success_ms FROM radar_source_policy WHERE tenant_id='b'").get()?.last_success_ms).toBeGreaterThan(0);
    expect(sqlite.prepare("SELECT count(*) n FROM mentions WHERE tenant_id='b'").get()?.n).toBe(0);
  } finally { sqlite.close(); }
});
type EnvQueue = ReturnType<typeof fixture>["env"]["COLLECTION_QUEUE"];

it("closes the external connector without approval, rejects an unverified redirect and keeps uncertain costs for reconciliation",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const bridge=vi.fn(async (_url:string,_init:RequestInit)=>new Response(null,{status:429,headers:{"Retry-After":"180"}}));
    activated(db,bridge);
    env.RADAR_RELEASE_APPROVED="false";
    expect(radarExecutionAllowed(env)).toBe(false);
    await expect(callGateway(env,"rss",{url:"https://boletim-radar.com.br/feed",host:"boletim-radar.com.br"})).rejects.toThrow();
    expect(bridge).not.toHaveBeenCalled();
    env.RADAR_RELEASE_APPROVED="true";
    await expect(callGateway(env,"rss",{url:"https://outro-boletim.com.br/feed",host:"boletim-radar.com.br"})).rejects.toThrow();
    expect(bridge).not.toHaveBeenCalled();
    expect(await scheduleRadarTenant(env,"a")).toBe(1);
    const entry=sqlite.prepare("SELECT job_id,run_id FROM radar_reservations").get()!;
    const msg={kind:"collect_source" as const,jobId:String(entry.job_id),tenantId:"a",sourceId:"source-a",runId:String(entry.run_id),triggerType:"scheduled" as const};
    await expect(executeJob(env,msg)).rejects.toThrow();
    expect(bridge).toHaveBeenCalledWith("https://radar-egress.invalid/v1/rss",expect.objectContaining({redirect:"error"}));
    expect(sqlite.prepare("SELECT charged_micros,state FROM radar_reservations").get()).toEqual({charged_micros:500,state:"unknown"});
    expect(await scheduleRadarTenant(env,"b")).toBe(0);
    await executeJob(env,msg);
    expect(bridge).toHaveBeenCalledTimes(1);
    bridge.mockResolvedValueOnce(new Response(null,{status:302}));
    await expect(callGateway(env,"rss",{url:"https://boletim-radar.com.br/feed",host:"boletim-radar.com.br"})).rejects.toThrow();
    expect(bridge).toHaveBeenCalledTimes(2);
    sqlite.exec("UPDATE users SET role='platform_admin' WHERE id IN ('user-a','user-b')");
    const [owner,other] = await Promise.all([createSession(env,"user-a"),createSession(env,"user-b")]);
    const receipt = { jobId:msg.jobId, amount:300, reference:"recibo-sintetico-001" };
    expect((await send(db,other,"/api/radar/reconcile","POST",receipt)).status).toBe(409);
    expect((await send(db,owner,"/api/radar/reconcile","POST",receipt)).status).toBe(200);
    expect((await send(db,owner,"/api/radar/reconcile","POST",receipt)).status).toBe(409);
    expect((await send(db,owner,"/api/radar/budget","PUT",{dailyMicros:600})).status).toBe(200);
    expect(sqlite.prepare("SELECT charged_micros,state FROM radar_reservations").get()).toEqual({charged_micros:300,state:"reconciled"});
  } finally { sqlite.close(); }
});

it("uses only catalog queries for discovery and leaves candidates without collection jobs",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const bridge=vi.fn(async (url:string,init:RequestInit)=>{
      expect(url).toBe("https://radar-egress.invalid/v1/search");
      const queries=JSON.parse(JSON.parse(String(init.body)).queryBatch) as string[];
      return Response.json({chargedMicros:200,candidates:[
        {url:"https://boletim-novo.com.br/artigo?source=local",title:"Portal sintético",discoveryQuery:queries[0]},
        {url:"https://boletim-novo.com.br/outro",title:"Outra notícia do mesmo domínio",discoveryQuery:queries[0]},
        {url:"https://irrelevante.com.br/",title:"Consulta sem catálogo",discoveryQuery:"fora do catálogo"},
      ]},{headers});
    });
    activated(db,bridge);
    Object.assign(env,{ RADAR_DISCOVERY_ENABLED:"true",RADAR_DISCOVERY_RESERVE_MICROS:"400" });
    const token=await createSession(env,"user-a");
    const payload={municipalityCode:"2211001",topics:["supply"],execute:true};
    expect((await send(db,token,"/api/radar/queries","POST",payload)).status).toBe(200);
    expect((await send(db,token,"/api/radar/queries","POST",payload)).status).toBe(409);
    expect(bridge).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare("SELECT url,status FROM radar_candidates WHERE domain='boletim-novo.com.br'").all()).toEqual([
      {url:"https://boletim-novo.com.br/artigo",status:"pending_review"},
    ]);
    expect(sqlite.prepare("SELECT count(*) n FROM work_jobs").get()?.n).toBe(0);
  } finally { sqlite.close(); }
});
