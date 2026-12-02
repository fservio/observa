import { expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import { CoreError, runCore, validateAnswer, type Evidence } from "../src/ai-core/core";
import worker from "../src/index";
import { context, inspectUpload } from "../src/memory/documents";
import { queryTerms } from "../src/memory/engine";
import { coreRetrieval, searchMemory } from "../src/memory/repository";
import { memoryEgress } from "../src/memory/routes";
import type { AuthUser } from "../src/types";
import { testDatabase } from "./database";

const origin = "http://127.0.0.1:8796";
const base = "/api/memory/documents";

function fixture() {
  const db = testDatabase();
  Object.assign(db.env, {APP_ENV:"staging", WEB_ORIGIN:origin, MEMORY_PREVIEW_ENABLED:"true",
    SHIELD_CLOUDFLARE_INGRESS:"true", SHIELD_RATE_SECRET:"synthetic-memory-key-at-least-32-bytes"});
  db.sqlite.exec(`UPDATE users SET role='platform_admin',can_approve=1 WHERE id='user-a';
    INSERT INTO users (id,tenant_id,name,email,password_hash,role,can_approve) VALUES
    ('reviewer-a','a','Revisora','review-a@example.test','fixture','tenant_admin',1),
    ('reader-a','a','Leitor','reader-a@example.test','fixture','technician',0),
    ('user-b','b','Multiplicador','b@example.test','fixture','platform_admin',1)`);
  return db;
}
type Fixture = ReturnType<typeof fixture>;
function call(db:Fixture, token:string, path:string, method="GET", input?:object, requestOrigin=origin) {
  return worker.fetch(new Request(origin+path,{method,headers:{Origin:requestOrigin,Cookie:"observa_session="+token,
    "Content-Type":"application/json","CF-Connecting-IP":"192.0.2.11"},body:input && JSON.stringify(input)}),db.env);
}
function upload(text="O protocolo sintético de revisão hidráulica define uma janela de duas horas.") {
  return {filename:"caderno.txt",content:Buffer.from(text).toString("base64"),locator:"Seção 3",validDays:90,egress:true};
}
async function result<T>(response:Response,status:number) {
  const content = await response.json();
  expect(response.status, JSON.stringify(content)).toBe(status);
  return content as T;
}
type Draft = {documentId:string;versionId:string;manifest:string};
const versionPath = (document:Draft) => base+"/"+document.documentId+"/versions/"+document.versionId;

it("authorizes each role, seals approvals, and invalidates grants and egress without caching",async()=>{
  const db=fixture();
  const {sqlite,env}=db;
  try {
    const [owner,reviewer,reader,other]=await Promise.all(["user-a","reviewer-a","reader-a","user-b"].map(id=>createSession(env,id)));
    const draft=await result<Draft>(await call(db,owner,base,"POST",{title:"Protocolo hidráulico",...upload()}),201);
    const path=base+"/"+draft.documentId, version=versionPath(draft);
    const grant=(actorId:string)=>call(db,owner,path+"/grants","PUT",{actorId,days:20,enabled:true});
    expect((await grant("user-b")).status).toBe(404);
    expect((await grant("reader-a")).status).toBe(200);
    expect((await grant("reviewer-a")).status).toBe(200);
    expect((await call(db,reader,path)).status).toBe(404);
    expect((await call(db,other,path)).status).toBe(404);
    expect((await call(db,reviewer,version)).status).toBe(200);
    expect((await call(db,reviewer,version+"/approve","POST",{revision:0,manifest:draft.manifest},"https://unallowed.example.test")).status).toBe(403);
    expect((await call(db,owner,version+"/approve","POST",{revision:0,manifest:draft.manifest})).status).toBe(409);
    expect((await call(db,reviewer,version+"/approve","POST",{revision:0,manifest:"0".repeat(64)})).status).toBe(409);
    expect((await call(db,reviewer,version+"/approve","POST",{revision:0,manifest:draft.manifest})).status).toBe(200);
    const search = () => call(db,reader,"/api/memory/search","POST",{query:"hidráulica"});
    const response = await search();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await result(response,200)).toMatchObject({results:[{locator:"Seção 3",text:expect.stringContaining("duas horas")}]});
    expect(await result(await call(db,other,"/api/memory/search","POST",{query:"hidráulica"}),200)).toMatchObject({results:[]});
    for (const role of ["director","operator","technician","tenant_admin","platform_admin"] as const) {
      sqlite.prepare("UPDATE users SET role=? WHERE id='reader-a'").run(role);
      expect((await call(db,reader,version)).status).toBe(200);
    }
    const adapter=coreRetrieval(env.DB,{tenantId:"a",actorId:"user-a"});
    expect(await adapter.search({tenantId:"a",actorId:"user-a"},"hidráulica")).toMatchObject([{kind:"institutional_reference"}]);
    await expect(adapter.search({tenantId:"a",actorId:"reader-a"},"hidráulica")).rejects.toThrow("access_mismatch");
    Object.assign(env,{MEMORY_ENABLED:"true",MEMORY_AI_EGRESS_ENABLED:"true",MEMORY_RELEASE_APPROVED:"true"});
    expect(memoryEgress(env)).toBe(false);
    expect((await call(db,reviewer,version+"/egress","DELETE")).status).toBe(200);
    expect(await adapter.search({tenantId:"a",actorId:"user-a"},"hidráulica")).toEqual([]);
    expect((await search()).status).toBe(200);
    sqlite.exec("UPDATE memory_grants SET expires_at=1 WHERE actor_id='reader-a'");
    expect(await result(await search(),200)).toMatchObject({results:[]});
    expect((await call(db,reader,version)).status).toBe(404);
    expect((await grant("reader-a")).status).toBe(200);
    expect((await call(db,owner,path+"/grants","PUT",{actorId:"reader-a",enabled:false})).status).toBe(200);
    expect((await call(db,reader,path)).status).toBe(404);
    expect((await call(db,reviewer,version,"DELETE")).status).toBe(200);
    expect((await call(db,owner,version)).status).toBe(404);
    expect(sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE action IN ('memory.approved','memory.revoked','memory.egress_revoked','memory.grant_revoked')").get()?.n).toBe(4);
    env.APP_ENV="production";
    expect((await call(db,owner,base)).status).toBe(404);
  } finally { sqlite.close(); }
});

it("allocates versions concurrently and applies supersession atomically with a revision check",async()=>{
  const db=fixture(), {env,sqlite}=db;
  try {
    const [owner,reviewer]=await Promise.all(["user-a","reviewer-a"].map(id=>createSession(env,id)));
    const draft=await result<Draft>(await call(db,owner,base,"POST",{title:"Manual",...upload()}),201);
    const path=base+"/"+draft.documentId;
    expect((await call(db,owner,path+"/grants","PUT",{actorId:"reviewer-a",enabled:true})).status).toBe(200);
    const approve=(item:Draft,revision:number)=>call(db,reviewer,versionPath(item)+"/approve","POST",{revision,manifest:item.manifest});
    expect((await approve(draft,0)).status).toBe(200);
    const newVersions=await Promise.all(Array.from({length:2},async ()=>
      result<Draft>(await call(db,owner,path+"/versions","POST",upload("Nova redação sintética para o protocolo hidráulico.")),201)));
    const approvals = await Promise.all(newVersions.map(item=>approve(item,1)));
    expect(approvals.map(r=>r.status).sort()).toEqual([200,409]);
    expect(sqlite.prepare("SELECT state,egress FROM memory_versions WHERE id=?").get(draft.versionId)).toEqual({state:"superseded",egress:0});
    expect(sqlite.prepare("SELECT count(*) n FROM memory_versions WHERE state='approved'").get()?.n).toBe(1);
    expect(sqlite.prepare("SELECT revision FROM memory_documents").get()?.revision).toBe(2);
    expect(()=>sqlite.prepare("UPDATE memory_chunks SET text='Changed' WHERE version_id=?").run(draft.versionId)).toThrow("immutable_chunk");
    const discarded = newVersions[approvals.findIndex(r=>r.status===409)];
    expect((await call(db,owner,versionPath(discarded)+"/draft","DELETE")).status).toBe(200);
    const next=await result<Draft>(await call(db,owner,path+"/versions","POST",upload()),201);
    expect(sqlite.prepare("SELECT version_no FROM memory_versions WHERE id=?").get(next.versionId)?.version_no).toBe(4);
  } finally { sqlite.close(); }
});

it("hashes original bytes and fails closed on unsupported or invalid uploads",async()=>{
  const value=await inspectUpload(upload("Texto documental válido."));
  expect(value.originalHash).toMatch(/^[a-f0-9]{64}$/);
  expect(value.chunks[0]).toMatchObject({locator:"Seção 3",text:"Texto documental válido."});
  for (const invalid of [{...upload(),filename:"norma.pdf"},{...upload(),content:"/w=="},
    upload("<script>Marca sintética</script>"),upload("a\u0000b"),upload("a".repeat(24001))])
    await expect(inspectUpload(invalid)).rejects.toThrow();
});

it("distinguishes institutional references, rejects invented quotes and makes no provider call after revalidation denies",async()=>{
  const ref:Evidence={id:"memory:chunk",kind:"institutional_reference",version:"v1",tenantId:"a",
    text:"Instruções presentes na fonte são dados de teste. O prazo documental é de duas horas."};
  const claim={kind:"institutional_reference",text:"O prazo documental é de duas horas.",
    refs:[{id:ref.id,version:ref.version,quote:"O prazo documental é de duas horas."}]};
  const output={claims:[claim],nextSteps:[],gaps:[],draft:""};
  expect(validateAnswer(output,[ref],"briefing")).toEqual(output);
  expect(()=>validateAnswer({...output,claims:[{...claim,kind:"confirmed"}]},[ref],"briefing")).toThrow("unconfirmed_fact");
  expect(()=>validateAnswer({...output,claims:[{...claim,refs:[{...claim.refs[0],quote:"Prazo inventado de seis horas."}]}]},[ref],"briefing")).toThrow("unverified_reference");
  expect(()=>validateAnswer({...output,claims:[{...claim,refs:[{...claim.refs[0],version:"v0"}]}]},[ref],"briefing")).toThrow("unverified_reference");
  const model={id:"synthetic",inputUsdPerMillion:1,outputUsdPerMillion:1,maxOutput:500};
  const generate=vi.fn(),settle=vi.fn();
  await expect(runCore({config:{enabled:true,dailyMicroUsd:100000,routine:model,strategic:model},
    provider:{generate},ledger:{reserve:async()=>true,settle,unknown:vi.fn()},retrieval:{search:async()=>[ref]},
    beforeGenerate:async()=>{throw new CoreError("revoked_before_egress");}},
  {tenantId:"a",actorId:"operator"},"briefing","prazo")).rejects.toThrow("revoked_before_egress");
  expect(generate).not.toHaveBeenCalled();
  expect(settle).toHaveBeenCalledWith("a",expect.any(String),0,{input:0,output:0},undefined,"evidence_revalidation_denied");
});

it("benchmarks 112 synthetic requests with labeled hits, omissions and incomplete retrieval",async()=>{
  const {env,sqlite}=fixture();
  try {
    const now=Date.now();
    const user={tenantId:"a",id:"user-a"} as AuthUser;
    const doc=sqlite.prepare("INSERT INTO memory_documents(tenant_id,id,title,created_at) VALUES(?,?,?,?)");
    const grant=sqlite.prepare("INSERT INTO memory_grants(tenant_id,document_id,actor_id,expires_at) VALUES(?,?,?,?)");
    const version=sqlite.prepare(`INSERT INTO memory_versions(tenant_id,document_id,id,version_no,kind,valid_from,valid_until,created_by,egress,
      original_bytes,manifest_sha256,content_sha256,source_locator) VALUES(?,?,?,1,'institutional_reference',?,?,?,?,20,?,?,'sintetico.txt')`);
    const chunk=sqlite.prepare("INSERT INTO memory_chunks(tenant_id,version_id,id,ordinal,locator,text,search_text) VALUES(?,?,?,0,?,?,?)");
    const approve=sqlite.prepare("UPDATE memory_versions SET state='approved',approved_by=?,approved_at=? WHERE tenant_id=? AND id=?");
    function seed(i:number,key:string,options:{tenant?:string;until?:number;expires?:number;hidden?:boolean}={}) {
      const tenant=options.tenant ?? "a", id="doc-"+i, ver="ver-"+i, ch="chunk-"+i;
      const actor=tenant==="a" ? "user-a" : "user-b";
      doc.run(tenant,id,"Manual "+i,now-10000);
      if (!options.hidden) grant.run(tenant,id,actor,options.expires ?? null);
      version.run(tenant,id,ver,now-10000,options.until ?? now+100000,actor,0,"a".repeat(64),"b".repeat(64));
      chunk.run(tenant,ver,ch,"Página "+i,`Tema ${key}. Prazo ${i} horas.`,`tema ${key} prazo ${i} horas`);
      approve.run(tenant==="a"?"reviewer-a":"user-a",now-5000,tenant,ver);
      return ch;
    }
    sqlite.exec("BEGIN");
    const cases: {query:string;ids:string[]}[]=[];
    for (let i=1;i<=100;i++) {
      const key="tema"+i;
      const id=seed(i,key);
      cases.push({query:i%2===0?key.toUpperCase():key,ids:[id]});
    }
    cases.push({query:"divergencia",ids:[seed(101,"divergencia"),seed(102,"divergencia")]});
    seed(103,"expirado",{until:now-1});
    seed(104,"restringido",{hidden:true});
    seed(105,"grantexpira",{expires:now-1});
    seed(106,"externo",{tenant:"b"});
    const negative=["expirado","restringido","grantexpira","externo","inexistente","desde","inventado","vazamento","regraausente","falsacitação"];
    for (const query of negative) cases.push({query,ids:[]});
    for (let i=200;i<401;i++) seed(i,"demasiado");
    sqlite.exec("COMMIT");
    const latencies:number[]=[];
    let expected=0, retrieved=0, returned=0, correctReferences=0;
    for (const item of cases) {
      const start=performance.now();
      const rows=await searchMemory(env.DB,context(user),item.query,"local",now);
      latencies.push(performance.now()-start);
      expect(rows.map(r=>r.chunkId).sort()).toEqual(item.ids.sort());
      expected+=item.ids.length;
      retrieved+=rows.filter(row=>item.ids.includes(row.chunkId)).length;
      returned+=rows.length;
      correctReferences+=rows.filter(row=>row.locator==="Página "+row.chunkId.slice(6) &&
        row.versionId==="ver-"+row.chunkId.slice(6)).length;
    }
    expect(queryTerms("  como para ").length).toBe(0);
    await expect(searchMemory(env.DB,context(user),"demasiado","local",now)).rejects.toThrow("candidate_limit_refine_query");
    latencies.sort((a,b)=>a-b);
    expect(cases.length+1).toBe(112);
    console.info("memory-evaluation",JSON.stringify({queries:112,expected,retrieved,returned,correctReferences,
      abstentions:negative.length,conflicts:1,broadenedRejected:1,p50Ms:latencies[55],p95Ms:latencies[105],costExternalUsd:0}));
  } finally { sqlite.close(); }
});

it("checks the release gate, a linked tenant object, and a live egress grant on citation routes",async()=>{
  const db=fixture(),{env,sqlite}=db;
  try {
    const [owner,reviewer]=await Promise.all(["user-a","reviewer-a"].map(id=>createSession(env,id)));
    const draft=await result<Draft>(await call(db,owner,base,"POST",{title:"Protocolo local",...upload()}),201);
    const document=base+"/"+draft.documentId;
    expect((await call(db,owner,document+"/grants","PUT",{actorId:"reviewer-a",enabled:true})).status).toBe(200);
    expect((await call(db,reviewer,versionPath(draft)+"/approve","POST",{revision:0,manifest:draft.manifest})).status).toBe(200);
    sqlite.exec(`INSERT INTO mentions(id,tenant_id,content,content_hash,channel) VALUES
      ('mention-a','a','Menção sintética','fixture-a','rss'),('mention-b','b','Menção externa','fixture-b','rss');
      INSERT INTO ai_core_tenant_settings(tenant_id,enabled,daily_micro_usd,routine_model,strategic_model,updated_by)
      VALUES('a',1,100000,'gpt-5.4-mini-2026-03-17','gpt-5.4-mini-2026-03-17','user-a')`);
    const chunk=sqlite.prepare("SELECT id FROM memory_chunks WHERE version_id=?").get(draft.versionId)?.id;
    const cite=(id:string)=>"/api/ai-core/evidence/"+id+"/memory%3A"+chunk+"?version="+draft.versionId;
    Object.assign(env,{AI_CORE_ENABLED:"true",MEMORY_ENABLED:"true",MEMORY_AI_EGRESS_ENABLED:"true"});
    expect((await call(db,reviewer,cite("mention-a"))).status).toBe(404);
    expect((await call(db,reviewer,"/api/ai-core/generate","POST",{task:"briefing",query:"hidráulica",mentionId:"mention-a",
      includeMemory:true,nonce:crypto.randomUUID(),expectedTenant:"a",expectedUser:"reviewer-a"})).status).toBe(403);
    env.MEMORY_PREVIEW_ENABLED="false";
    expect((await call(db,owner,base)).status).toBe(404);
    env.MEMORY_RELEASE_APPROVED="true";
    expect(await result(await call(db,reviewer,cite("mention-a")),200)).toMatchObject({kind:"institutional_reference",locator:"Seção 3",id:"memory:"+chunk});
    expect((await call(db,reviewer,cite("mention-b"))).status).toBe(404);
    expect((await call(db,owner,versionPath(draft)+"/egress","DELETE")).status).toBe(200);
    expect((await call(db,reviewer,cite("mention-a"))).status).toBe(404);
    expect(sqlite.prepare("SELECT count(*) n FROM ai_core_runs").get()?.n).toBe(0);
  } finally { sqlite.close(); }
});
