import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { getDashboardSummary, listMentions } from "../src/data";
import { createSession } from "../src/auth";
import { atlasAvailable } from "../src/atlas/routes";
import { atlasWindow, catalogFor, editions, municipality, territorialContext } from "../src/atlas/repository";
import worker from "../src/index";
import { testDatabase } from "./database";

const origin="http://127.0.0.1:8797";
const city="2211001", nearby="2200400", coast="2207702";
const root="/api/atlas";
const now=Date.now();
const win=atlasWindow(30,now);
const stamp=(ms:number)=>new Date(ms).toISOString();
const inWindow=stamp(win.endMs-3600_000);
const after=stamp(win.endMs);
function fixture() {
  const db=testDatabase();
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,ATLAS_PREVIEW_ENABLED:"true",
    RADAR_PREVIEW_ENABLED:"true",NEXUS_ENABLED:"true",SENTINEL_ENABLED:"true",MEMORY_PREVIEW_ENABLED:"true"});
  db.sqlite.exec(`
    UPDATE users SET role='platform_admin',can_approve=1 WHERE id='user-a';
    INSERT INTO users (id,tenant_id,name,email,password_hash,role,can_approve) VALUES
    ('user-b','b','Outra','outro@example.test','synthetic','platform_admin',1),
    ('reviewer-a','a','Revisora','review-a@example.test','synthetic','tenant_admin',1);
    INSERT INTO atlas_service_grants VALUES
    ('a','user-a','${city}',${now-10000},${now+100000},${win.startMs-1},'fixture-authorized'),
    ('a','user-a','${nearby}',${now-10000},${now+100000},${win.endMs-7200_000},'fixture-partial'),
    ('b','user-b','${coast}',${now-10000},${now+100000},${win.startMs-1},'fixture-other');
    INSERT INTO sources(id,tenant_id,type,name,provider,base_url,status,last_collected_at) VALUES
    ('src-a','a','rss','Fonte sintética','rss','https://example.test/feed','active','${stamp(now-10000)}'),
    ('src-old','a','rss','Fonte vencida','rss','https://example.test/old','active','${stamp(now-7*86400000)}');
    INSERT INTO radar_expected_sources(tenant_id,source_id,municipality_code,added_by) VALUES
    ('a','src-a','${city}','user-a'),('a','src-old','${city}','user-a');
    INSERT INTO mentions (id,tenant_id,source_id,content,content_hash,channel,captured_at,published_at,municipality_code,classification_status,status) VALUES
    ('m-a','a','src-a','Relato sintético fixado','hash-a','rss','${inWindow}','${inWindow}','${city}','completed','triaged'),
    ('m-redacted','a','src-a','PARTICULAR-NUNCA-EXIBIR','hash-redacted','rss','${inWindow}','${inWindow}','${city}','completed','triaged'),
    ('m-a-near','a','src-a','Relato de outro município','hash-near','rss','${inWindow}','${inWindow}','${nearby}','completed','triaged'),
    ('m-old-near','a','src-a','Anterior ao recorte','hash-old','rss','${stamp(win.endMs-8*3600_000)}','${inWindow}','${nearby}','completed','triaged'),
    ('m-dismiss','a','src-a','Descartado','hash-dismiss','rss','${inWindow}','${inWindow}','${city}','completed','dismissed'),
    ('m-after','a','src-a','Limite exclusivo','hash-after','rss','${after}','${after}','${city}','completed','new'),
    ('m-b','b',NULL,'Outra organização','hash-b','rss','${inWindow}','${inWindow}','${city}','completed','triaged');
    INSERT INTO cases (id,tenant_id,title,category,severity,municipality_code,created_at) VALUES
    ('case-a','a','CASO-COM-CONTEÚDO-RESTRITO','agua','P2','${city}','${inWindow}'),
    ('case-merged','a','Caso fundido','agua','P2','${nearby}','${inWindow}'),
    ('case-other','b','Caso de outro tenant','agua','P1','${city}','${inWindow}');
    UPDATE cases SET merged_into='case-a' WHERE id='case-merged';
    INSERT INTO case_mentions(case_id,mention_id) VALUES ('case-a','m-a'),('case-a','m-a-near');
    INSERT INTO operational_incidents(id,tenant_id,title,incident_type,municipality,municipality_code,started_at,created_at,created_by)
    VALUES ('incident-a','a','Incidente em investigação','water','Teresina','${city}','${inWindow}','${inWindow}','user-a');
    INSERT INTO sentinel_alerts(id,tenant_id,case_id,kind,priority,opened_at,evidence_json) VALUES
    ('alert-a','a','case-a','severity_p2',2,'${inWindow}','{}'),('alert-b','b','case-other','severity_p1',1,'${inWindow}','{}');
  `);
  return db;
}
type Fixture=ReturnType<typeof fixture>;
function call(db:Fixture,token:string,path:string,method="GET") {
  return worker.fetch(new Request(origin+path,{method,headers:{Origin:origin,Cookie:"observa_session="+token}}),db.env);
}
async function json(response:Response) {
  const body=await response.json() as Record<string,any>;
  expect(response.status,JSON.stringify(body)).toBe(200);
  return body;
}

it("matches the complete official IBGE catalog, territorial annex, demography and OBS-004 geometry",async()=>{
  const {env,sqlite}=fixture();
  try {
    const c=await catalogFor(env);
    expect(c.municipalities).toHaveLength(224);
    expect(c.territories).toHaveLength(12);
    const memberships=c.territories.map(td=>c.municipalities.filter(item=>item.territoryId===td.id).length);
    expect(memberships.reduce((a,b)=>a+b,0)).toBe(224);
    expect(c.municipalities.find(m=>m.name==="Piripiri")?.territoryId).toBe("TD02");
    expect(c.municipalities.find(m=>m.name==="Vou Não Existir")).toBeUndefined();
    expect(c.municipalities.find(m=>m.name==="Teresina")?.territoryId).toBe("TD04");
    const raw=readFileSync(new URL("../../web/public/geo/piaui-municipios.geojson",import.meta.url),"utf8").replaceAll("\r\n","\n");
    expect(createHash("sha256").update(raw).digest("hex")).toBe(editions.geometry.sha256);
    const shapes=JSON.parse(raw).features as {properties:{CD_MUN?:string;codarea?:string};geometry:{type:string;coordinates:number[][][][]}}[];
    expect(new Set(shapes.map(s=>String(s.properties.CD_MUN??s.properties.codarea)))).toEqual(new Set(c.municipalities.map(m=>m.code)));
    for (const shape of shapes) {
      const polygons=shape.geometry.type==="MultiPolygon"?shape.geometry.coordinates:[shape.geometry.coordinates as unknown as number[][][]];
      for (const poly of polygons) for (const ring of poly) {
        expect(ring.length).toBeGreaterThanOrEqual(4);
        expect(ring[0]).toEqual(ring.at(-1));
        expect(ring.every(([x,y])=>x>=-50&&x<=-38&&y>=-13&&y<=-1)).toBe(true);
      }
    }
  } finally { sqlite.close(); }
});

it("enforces all roles, operational grants, window bounds and regional case deduplication",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const [a,b]=await Promise.all([createSession(env,"user-a"),createSession(env,"user-b")]);
    const route=root+"/municipalities/"+city;
    expect((await call(db,"invalid",route)).status).toBe(401);
    expect((await call(db,a,route+"?tenant=b")).status).toBe(400);
    expect((await call(db,a,route+"?days=365")).status).toBe(400);
    expect((await call(db,a,route,"DELETE")).status).toBe(404);
    const detailResponse=await call(db,a,route);
    expect(detailResponse.headers.get("cache-control")).toBe("no-store");
    const data=await json(detailResponse);
    expect(data).toMatchObject({signals:{value:2,complete:true},cases:{value:1,complete:true},incidents:{value:1,complete:true},
      scope:"authorized_service_area",population:{year:2022}, coverageStatus:"partial", coverage:{expected:2,healthy:1,comparableThroughoutWindow:false},
      signalsPer10000:null,sentinel:{items:[{kind:"severity_p2"}]},nexus:{complete:true}});
    expect(JSON.stringify(data)).not.toMatch(/PARTICULAR|RESTRITO/);
    sqlite.exec("UPDATE operational_incidents SET status='confirmed' WHERE id='incident-a'");
    const historical=await json(await call(db,a,route));
    expect(historical.events.items).toContainEqual(expect.objectContaining({kind:"incidents",status:"confirmation_unavailable"}));
    expect(await json(await call(db,a,root+"/municipalities/"+nearby))).toMatchObject({signals:{value:1,complete:false},cases:{value:0,complete:false}});
    expect(await json(await call(db,b,route))).toMatchObject({operationalAvailable:false, signals:null,cases:null,events:null,sentinel:null,memory:null});
    expect(await json(await call(db,b,root+"/municipalities/"+coast))).toMatchObject({signals:{value:0,complete:true},coverage:null});
    const total=await json(await call(db,a,root+"/overview"));
    expect(total.municipalities).toHaveLength(224);
    const matches=total.regions.flatMap((region:any)=>[region.cases.observedSubtotal??0]);
    expect(matches.reduce((x:number,y:number)=>x+y,0)).toBe(1);
    expect(total.regions.every((region:any)=>region.cases.total===null)).toBe(true);
    expect(await json(await call(db,a,root+"/lookup?q=Teresina"))).toEqual({status:"exact",candidates:[city]});
    for(const role of ["platform_admin","tenant_admin","director","operator","technician"]){
      sqlite.prepare("UPDATE users SET role=? WHERE id='user-a'").run(role);
      const row=await json(await call(db,a,route));
      expect(row.signals.value).toBe(2);
      expect(row.nexus!==null).toBe(["platform_admin","tenant_admin"].includes(role));
      expect(row.coverage!==null).toBe(["platform_admin","tenant_admin","technician"].includes(role));
    }
    sqlite.prepare("UPDATE atlas_service_grants SET expires_at_ms=? WHERE tenant_id='a' AND municipality_code=?").run(now-1,city);
    expect(await json(await call(db,a,route))).toMatchObject({signals:null,events:null,operationalAvailable:false});
    expect(()=>sqlite.exec(`INSERT INTO atlas_service_grants VALUES ('a','user-b','${city}',0,100,0,'incorrect')`)).toThrow("atlas_grant_tenant_mismatch");
  } finally { sqlite.close(); }
});

it("only reuses Memory references with active document grants, matching versions and approved validity",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const token=await createSession(env,"user-a");
    sqlite.exec(`INSERT INTO memory_documents(tenant_id,id,title,created_at) VALUES ('a','doc','Manual sintético',${now-2});
      INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES ('a','doc','user-a');
      INSERT INTO memory_versions(tenant_id,document_id,id,version_no,kind,valid_from,valid_until,content_sha256,source_locator,created_by,
      original_bytes,manifest_sha256) VALUES ('a','doc','ver',1,'institutional_reference',${now-10},${now+90000},'${"b".repeat(64)}','fixture.txt','user-a',25,'${"a".repeat(64)}');
      INSERT INTO memory_chunks(tenant_id,version_id,id,ordinal,locator,text,search_text)
      VALUES('a','ver','chunk',0,'Seção 1','TRECHO-SECRETO-SINTÉTICO','trecho secreto sintetico');
      UPDATE memory_versions SET state='approved',approved_by='reviewer-a',approved_at=${now-1} WHERE id='ver';
      INSERT INTO atlas_memory_links VALUES ('a','doc','ver','${city}','reviewer-a',${now-1},'fixture');
    `);
    const endpoint=root+"/municipalities/"+city;
    const row=await json(await call(db,token,endpoint));
    expect(row.memory).toMatchObject({items:[{title:"Manual sintético",version:1}]});
    expect(JSON.stringify(row)).not.toContain("TRECHO-SECRETO");
    sqlite.exec("DELETE FROM memory_grants");
    expect(await json(await call(db,token,endpoint))).toMatchObject({memory:{items:[]}});
    sqlite.exec(`INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES ('a','doc','user-a');
      UPDATE memory_versions SET state='revoked' WHERE id='ver'`);
    expect(await json(await call(db,token,endpoint))).toMatchObject({memory:{items:[]}});
    const data=await municipality(env,{tenantId:"a",id:"user-a",role:"platform_admin"} as any,
      await catalogFor(env),city,win,Date.now());
    const context=territorialContext(data);
    expect(context).toMatchObject({kind:"territorial_context",requiresHumanReview:true,coverageHistoricalComparable:false});
    expect(context).not.toHaveProperty("tenantId");
  } finally { sqlite.close(); }
});

it("uses completed Fortaleza dates and requires release approval outside loopback",async()=>{
  expect(atlasWindow(7,Date.parse("2026-12-02T02:59:59Z"))).toEqual({
    startMs:Date.parse("2026-11-24T03:00:00Z"),endMs:Date.parse("2026-12-01T03:00:00Z")});
  const {env,sqlite}=fixture();
  try {
    expect(atlasAvailable(env)).toBe(true);
    env.WEB_ORIGIN="https://atlas.example.test";
    expect(atlasAvailable(env)).toBe(false);
    env.ATLAS_PREVIEW_ENABLED="false";
    env.ATLAS_ENABLED="true";
    expect(atlasAvailable(env)).toBe(false);
    env.ATLAS_RELEASE_APPROVED="true";
    expect(atlasAvailable(env)).toBe(true);
    env.APP_ENV="production";
    expect(atlasAvailable(env)).toBe(false);
  } finally { sqlite.close(); }
});

it("keeps the Executive Matrix count when opening an Atlas municipality with today's capture",async()=>{
  const db=fixture(),{env,sqlite}=db;
  const cocal="2202703";
  try {
    sqlite.prepare("INSERT INTO atlas_service_grants VALUES ('a','user-a',?,?,?,?,?)")
      .run(cocal,now-10000,now+100000,0,"fixture");
    sqlite.prepare(`INSERT INTO mentions(id,tenant_id,content,content_hash,channel,captured_at,municipality_code,classification_status,status)
      VALUES ('cocal-new','a','Relato novo','cocal-web','web',?,?, 'pending','new'),
             ('cocal-other','a','Outro canal','cocal-rss','rss',?,?, 'completed','new')`)
      .run(after,cocal,after,cocal);
    const dashboard=await getDashboardSummary(env,"a","30",{channel:"web"});
    expect(dashboard.municipalities.find(row=>row.ibgeCode===cocal)).toMatchObject({mentions:1});
    const token=await createSession(env,"user-a");
    const route=root+"/municipalities/"+cocal;
    expect(await json(await call(db,token,route))).toMatchObject({signals:{value:0}});
    const live = await json(await call(db,token,route+"?basis=live&days=30"));
    expect(live).toMatchObject({signals:{value:2},cases:{value:0},incidents:{value:0}});
    expect(live.events.items.filter((row:{kind:string})=>row.kind==="signals")).toHaveLength(2);
    expect(await json(await call(db,token,root+"/overview?basis=live"))).toMatchObject({
      municipalities:expect.arrayContaining([expect.objectContaining({code:cocal,signals:{value:2,complete:true}})]),
    });
    expect(await listMentions(env,"a","100")).toContainEqual(expect.objectContaining({
      id:"cocal-new",development_territory:"Planície Litorânea",
    }));
    const query=new URLSearchParams({basis:"executive",days:"30",asOf:dashboard.generatedAt,channel:"web"});
    const detail=await json(await call(db,token,route+"?"+query));
    expect(detail).toMatchObject({signals:{value:1},cases:{value:0},incidents:{value:0}});
    expect(detail.events.items.filter((row:{kind:string})=>row.kind==="signals")).toHaveLength(1);
    expect((await json(await call(db,token,root+"/overview?"+query))).municipalities
      .find((row:{code:string})=>row.code===cocal)).toMatchObject({signals:{value:1}});
  } finally { sqlite.close(); }
});
