import { expect,it,vi } from "vitest";
import { createSession } from "../src/auth";
import { D1Ledger, listPilotUsage, reconcileRun } from "../src/ai-core/ledger";
import { MODELS } from "../src/ai-core/config";
import { cacheKey } from "../src/semantic/engine";
import { SemanticLedger,reconcileEmbedding } from "../src/semantic/ledger";
import { MemoryRepository } from "../src/semantic/repository";
import { semanticCore } from "../src/semantic/service";
import { nexusSuggestions } from "../src/semantic/relations";
import { embeddingConfig } from "../src/semantic/config";
import worker from "../src/index";
import { testDatabase } from "./database";
import type { AuthUser } from "../src/types";

const origin="http://127.0.0.1:8798", now=Date.now();
const owner={id:"user-a",tenantId:"a",role:"platform_admin"} as AuthUser;
const context={actorId:owner.id,tenantId:owner.tenantId};
const root="/api/semantic";
const lexical="Torneira sem pressão após a intervenção no abastecimento do bairro.";

function fixture() {
  const db=testDatabase();
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,SEMANTIC_ENABLED:"true",
    SEMANTIC_RELEASE_APPROVED:"true",SEMANTIC_AI_EGRESS_ENABLED:"true",SEMANTIC_DIMENSIONS:"2",
    MEMORY_ENABLED:"true",MEMORY_RELEASE_APPROVED:"true",MEMORY_AI_EGRESS_ENABLED:"true",
    ATLAS_ENABLED:"true",ATLAS_RELEASE_APPROVED:"true",OPENAI_API_KEY:"fixture-never-sent",
    SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"synthetic-semantic-key-at-least-32-bytes"});
  db.sqlite.exec(`UPDATE users SET role='platform_admin',can_approve=1 WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role,can_approve) VALUES
    ('reader','a','Revisora','review@example.test','fixture','tenant_admin',1),
    ('user-b','b','Outra','outro@example.test','fixture','platform_admin',1);
    INSERT INTO ai_core_tenant_settings(tenant_id,enabled,daily_micro_usd,routine_model,strategic_model,updated_by)
    VALUES('a',1,100000,'${MODELS[0].id}','${MODELS[1].id}','user-a'),
    ('b',1,100000,'${MODELS[0].id}','${MODELS[1].id}','user-b');
    INSERT INTO semantic_policy VALUES ('a',1,1,'fixture-approved'),('b',1,1,'fixture-approved');
    INSERT INTO atlas_service_grants VALUES ('a','user-a','2211001',${now-10},${now+100000},0,'fixture-authorized');`);
  const seed=(tenant:string,actor:string,reviewer:string,doc:string,chunk:string,version:string,message:string,egress:number)=>{
    const id=doc.replaceAll(" ","-");
    db.sqlite.prepare("INSERT INTO memory_documents(tenant_id,id,title,created_at) VALUES(?,?,?,?)").run(tenant,id,doc,now-3000);
    db.sqlite.prepare("INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES(?,?,?)").run(tenant,id,actor);
    db.sqlite.prepare(`INSERT INTO memory_versions(tenant_id,document_id,id,version_no,kind,valid_from,valid_until,egress,
      content_sha256,source_locator,created_by,original_bytes,manifest_sha256)
      VALUES(?,?,?,1,'institutional_reference',?,?,?,?,?,?,100,?)`).run(tenant,id,version,now-3000,now+100000,egress,
        "a".repeat(64),"sintetico.txt",actor,"b".repeat(64));
    db.sqlite.prepare("INSERT INTO memory_chunks(tenant_id,version_id,id,ordinal,locator,text,search_text) VALUES(?,?,?,0,'Seção 1',?,?)")
      .run(tenant,version,chunk,message,message.toLowerCase().replace(/[^\p{L}]+/gu," "));
    db.sqlite.prepare("UPDATE memory_versions SET state='approved',approved_by=?,approved_at=? WHERE tenant_id=? AND id=?").run(reviewer,now-1000,tenant,version);
  };
  seed("a","user-a","reader","Manual A","chunk-a","v-a",lexical,1);
  seed("a","user-a","reader","Manual B","chunk-b","v-b","Esgotamento sanitário regula a coleta de resíduos e o tratamento.",1);
  seed("a","user-a","reader","Manual restrito","chunk-c","v-c","Aviso local. Nenhum envio externo autorizado.",0);
  seed("b","user-b","reader","SEGREDO-FIXTURE","chunk-bb","v-bb","Registro de outra organização em ambiente sintético.",1);
  db.sqlite.prepare("INSERT INTO atlas_memory_links VALUES ('a','Manual-A','v-a','2211001','reader',?,'fixture')").run(now-10);
  return db;
}
type Fixture=ReturnType<typeof fixture>;
function call(db:Fixture,token:string,path:string,data?:object) {
  return worker.fetch(new Request(origin+root+path,{method:data?"POST":"GET",
    headers:{Origin:origin,Cookie:"observa_session="+token,"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.11"},
    body:data&&JSON.stringify(data)}),db.env);
}
async function json(response:Response,status:number) {
  const body=await response.json() as Record<string,any>;
  expect(response.status,JSON.stringify(body)).toBe(status);
  return body;
}
function provider(values=[1,0]) {
  return Response.json({model:"text-embedding-3-small",data:[{index:0,embedding:values}],usage:{prompt_tokens:5,total_tokens:5}},
    {headers:{"x-request-id":"req_fixture1"}});
}

it("indexes an authorized chunk once and retrieves it semantically outside the lexical result set",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const token=await createSession(env,"user-a"),other=await createSession(env,"user-b");
    const transport=vi.fn(async (_url:string, _init:RequestInit)=>provider());
    vi.stubGlobal("fetch",transport);
    const replies=await Promise.all(Array.from({length:2},()=>call(db,token,"/index",{chunkId:"chunk-a",nonce:crypto.randomUUID()})));
    expect(replies.some(r=>r.status===200)).toBe(true);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare("SELECT count(*) n FROM semantic_vectors").get()?.n).toBe(1);
    expect(await json(await call(db,token,"/index",{chunkId:"chunk-a",nonce:crypto.randomUUID()}),200)).toEqual({state:"cached"});
    await expect(semanticCore(env,owner,crypto.randomUUID(),async()=>owner).search(context,"desabastecimento"))
      .rejects.toThrow("Cobertura vetorial insuficiente");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await json(await call(db,token,"/search",{query:"desabastecimento",mode:"lexical"}),200)).toMatchObject({results:[]});
    const hybrid=await json(await call(db,token,"/search",{query:"desabastecimento pessoa@example.test",mode:"hybrid",nonce:crypto.randomUUID()}),200);
    expect(hybrid).toMatchObject({mode:"hybrid",coverage:1/3,results:[{chunkId:"chunk-a",indexed:true,semanticRank:1,title:"Manual A"}]});
    expect(JSON.stringify(hybrid)).not.toContain("values");
    const sent=JSON.parse(String(transport.mock.calls.at(-1)?.[1].body));
    expect(sent.input).toContain("[e-mail omitido]");
    expect(sent.input).not.toContain("pessoa@example.test");
    expect(await json(await call(db,other,"/status"),200)).toMatchObject({candidateCount:1,indexed:0});
    expect((await call(db,token,"/index",{chunkId:"chunk-c",nonce:crypto.randomUUID()})).status).toBe(404);
    expect((await call(db,token,"/search",{query:"torneira",mode:"lexical",municipalityCode:"2207702"})).status).toBe(404);
    expect(await json(await call(db,token,"/search",{query:"torneira",mode:"lexical",municipalityCode:"2211001"}),200))
      .toMatchObject({results:[{chunkId:"chunk-a"}]});
    const {space}=embeddingConfig(env), repo=new MemoryRepository(env.DB,owner,space);
    const current=await repo.indexTarget(context,"chunk-a",Date.now());
    expect(current?.key).toBe(await cacheKey("a","memory:chunk-a","v-a",lexical,space));
    const otherRevision=new MemoryRepository(env.DB,owner,{...space,revision:"v-new"});
    expect((await otherRevision.indexTarget(context,"chunk-a",Date.now()))?.cached).toBe(false);
    sqlite.exec("UPDATE memory_versions SET state='superseded',egress=0 WHERE id='v-a'");
    expect(sqlite.prepare("SELECT count(*) n FROM semantic_vectors").get()?.n).toBe(0);
    expect(await repo.indexTarget(context,"chunk-a",Date.now())).toBeNull();
  } finally { vi.unstubAllGlobals();sqlite.close(); }
});

it("does not write a vector after a concurrent revocation and charges only measured usage",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const token=await createSession(env,"user-a");
    vi.stubGlobal("fetch",vi.fn(async()=>{
      sqlite.exec("UPDATE memory_versions SET egress=0 WHERE id='v-a'");
      return provider();
    }));
    expect((await call(db,token,"/index",{chunkId:"chunk-a",nonce:crypto.randomUUID()})).status).toBe(409);
    expect(sqlite.prepare("SELECT state,input_tokens,charged_micro_usd FROM semantic_runs").get())
      .toMatchObject({state:"settled",input_tokens:5,charged_micro_usd:1});
    expect(sqlite.prepare("SELECT count(*) n FROM semantic_vectors").get()?.n).toBe(0);
  } finally { vi.unstubAllGlobals();sqlite.close(); }
});

it("holds unknown charges, shares the cap atomically and reconciles individual references only once",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const token=await createSession(env,"user-a");
    vi.stubGlobal("fetch",vi.fn(async()=>{throw new Error("local simulated timeout");}));
    expect((await call(db,token,"/index",{chunkId:"chunk-a",nonce:crypto.randomUUID()})).status).toBeGreaterThanOrEqual(500);
    const pending=sqlite.prepare("SELECT state,request_id,charged_micro_usd FROM semantic_runs").get()!;
    expect(pending.state).toBe("unknown");
    expect(Number(pending.charged_micro_usd)).toBeGreaterThan(0);
    const day=new Date().toISOString().slice(0,10);
    const core=new D1Ledger(env.DB,"user-a"), semantic=new SemanticLedger(env.DB,owner,"embedding_query",embeddingConfig(env).space);
    const races=await Promise.all([core.reserve("a",day,"c".repeat(64),65000,100000,MODELS[0].id,"briefing"),
      semantic.reserve("a","d".repeat(64),65000,day,100000)]);
    expect(races.filter(Boolean)).toHaveLength(1);
    expect((await listPilotUsage(env.DB,"a")).totals?.pending).toBeGreaterThan(65000);
    const id=String(pending.request_id);
    expect(await reconcileEmbedding(env.DB,owner,id,7,"receipt_fixture")).toEqual({reconciled:true});
    await expect(reconcileEmbedding(env.DB,owner,id,8,"receipt_fixture")).rejects.toThrow();
    if (!races[0]) {
      // A separate Core receipt can be created without changing the shared arithmetic under test.
      sqlite.exec(`INSERT INTO ai_core_runs(tenant_id,request_id,actor_id,day,reserved_micro_usd,charged_micro_usd,model,task,price_version,policy_version,state)
        VALUES('a','${"c".repeat(64)}','user-a','${day}',50,50,'fixture','briefing','fixture','fixture','unknown')`);
    } else await core.unknown("a","c".repeat(64),"fixture");
    await expect(reconcileRun(env.DB,"a","user-a","c".repeat(64),7,"receipt_fixture")).rejects.toThrow();
  } finally { vi.unstubAllGlobals();sqlite.close(); }
});

it("provides lexical preview for authorized profiles and refuses all paid routes without release",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    env.SEMANTIC_PREVIEW_ENABLED="true";
    const token=await createSession(env,"user-a");
    const transport=vi.fn();
    vi.stubGlobal("fetch",transport);
    const response=await call(db,token,"/status");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await json(response,200)).toMatchObject({canIndex:false,canHybrid:false,candidateCount:3});
    for(const role of ["platform_admin","tenant_admin","technician","operator","director"]){
      sqlite.prepare("UPDATE users SET role=? WHERE id='user-a'").run(role);
      expect((await call(db,token,"/search",{query:"torneira",mode:"lexical"})).status).toBe(200);
    }
    expect((await call(db,token,"/index",{chunkId:"chunk-a",nonce:crypto.randomUUID()})).status).toBe(403);
    expect((await call(db,token,"/search",{query:"torneira",mode:"hybrid",nonce:crypto.randomUUID()})).status).toBe(403);
    expect(transport).not.toHaveBeenCalled();
    env.SEMANTIC_DIMENSIONS="1537";
    expect(()=>embeddingConfig(env)).toThrow("invalid_semantic_dimensions");
  } finally { vi.unstubAllGlobals();sqlite.close(); }
});

it("requires territory, theme, time, and human review for local Nexus suggestions",()=>{
  const base={id:"a",tenantId:"a",municipalityCode:"2211001",categoryCode:"water",sourceId:null, title:"Queda da pressão no bairro",
    text:"Equipes locais registraram queda da pressão nas torneiras depois das obras da adutora municipal.",publishedAt:"2026-12-01T09:00:00Z"};
  const duplicate={...base,id:"b",publishedAt:"2026-12-01T10:00:00Z"};
  expect(nexusSuggestions("a",[base,duplicate,{...duplicate,id:"c",municipalityCode:"2207702"},
    {...duplicate,id:"d",categoryCode:"quality"},{...duplicate,id:"e",publishedAt:"2026-12-04T10:00:00Z"},
    {...duplicate,id:"f",text:"Não "+duplicate.text}]).suggestions).toEqual([{from:"a",to:"b",requiresReview:true}]);
});


it("requires shared headline terms before suggesting a link from a repeated sidebar", () => {
  const base = { id: "a", tenantId: "a", municipalityCode: "2211001", categoryCode: "water", sourceId: null,
    title: "Futebol municipal tem rodada dupla", publishedAt: "2026-12-01T09:00:00Z",
    text: "Últimas matérias: moradores relatam falta de água e equipes inspecionam a rede de abastecimento no município.".repeat(10) };
  const unrelated = { ...base, id: "b", title: "Secretaria promove feira de artesanato regional" };
  const related = { ...base, id: "c", title: "Rodada dupla do futebol municipal reúne torcedores" };
  expect(nexusSuggestions("a", [base, unrelated, related]).suggestions).toEqual([{from: "a", to: "c", requiresReview: true}]);
});
