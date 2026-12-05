import {expect,it,vi} from "vitest";
import {saveAISettings} from "../src/ai-settings";
import {enqueueHistoricalRecovery,processHistoricalRecovery,recoveryOverview} from "../src/historical-recovery";
import {getDashboardSummary,listMentions} from "../src/data";
import {listJobs} from "../src/jobs";
import {OpenAIHttpError} from "../src/openai";
import type {HistoricalRecoveryMessage} from "../src/types";
import {testDatabase} from "./database";

const reference="Os moradores de Teresina relatam falta de água desde o início da manhã.";
const body=reference.repeat(5)+" Contato (86) 99999-1234.";
const now=()=>Date.now();

async function fixture() {
  const {env,sqlite}=testDatabase();
  Object.assign(env,{APP_ENV:"production",PRODUCTION_INTERNAL_ENABLED:"true",SHIELD_CLOUDFLARE_INGRESS:"true",
    WEB_ORIGIN:"https://observa.example.test",FINOPS_METERED_EGRESS_ENABLED:"true",HISTORICAL_RECOVERY_ENABLED:"true"});
  await saveAISettings(env,"a","user-a",{enabled:true,model:"gpt-6.1-terra",apiKey:"test-recovery-key"});
  sqlite.exec(`INSERT INTO finops_monthly_policy VALUES('observa',40000,0,'OBS-026D');
    INSERT INTO finops_ptax VALUES('2026-12-03',0,CAST(unixepoch('subsec')*1000 AS INTEGER)+3600000,5606500,645,'BCB/PTAX/USD/venda',0);
    INSERT INTO historical_recovery_program VALUES('a','pilot','OBS-027B',0);
    INSERT INTO sources(id,tenant_id,type,provider,name,base_url,status) VALUES('site','a','news_portal','direct','Site','https://example.test/','paused');
    INSERT INTO monitoring_terms(id,tenant_id,term,action,match_type,channels_json,status) VALUES
      ('water','a','falta de água','include','phrase','["web"]','active');`);
  const sent:HistoricalRecoveryMessage[]=[];
  Object.assign(env,{COLLECTION_QUEUE:{send:async (msg:HistoricalRecoveryMessage)=>{sent.push(msg);}}});
  function add(id:string,position:number,link="https://example.test/noticia-1"){
    sqlite.prepare(`INSERT INTO mentions(id,tenant_id,source_id,content,content_hash,channel,classification_status,canonical_url)
      VALUES(?,'a','site',?,?,'web','failed',?)`).run(id,body,id,link);
    sqlite.prepare("INSERT INTO historical_recovery_items(tenant_id,mention_id,position,content_hash) VALUES ('a',?,?,?)").run(id,position,id);
  }
  return {env,sqlite,sent,add};
}

it("runs the pilot within a single shared reservation and preserves the underlying content",async()=>{
  const {env,sqlite,sent,add}=await fixture();
  try{
    add("pilot",1); add("not-yet",11);
    sqlite.prepare("UPDATE mentions SET title=? WHERE id='pilot'").run("Moradores de Teresina relatam falta de água");
    vi.stubGlobal("fetch",vi.fn(async(_url,init)=>{
      expect(JSON.parse(String(init.body)).input).not.toContain("99999");
      return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({
        relevant:true,kind:"news",category:"Falta de água",severity:"P3",confidence:.9,municipality:"Teresina",territory:null,
        sentiment:"neutral",summary:"Relato local",evidence:[reference],riskFlags:[],requiresHumanReview:false,
      })}]}],usage:{input_tokens:300,output_tokens:120}});
    }));
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent:1});
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent:0});
    await Promise.all([processHistoricalRecovery(env,sent[0]),processHistoricalRecovery(env,sent[0])]);
    await processHistoricalRecovery(env,{...sent[0],tenantId:"b"});
    expect(fetch).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT classification_status,content,municipality,municipality_code FROM mentions WHERE id='pilot'").get())
      .toEqual({classification_status:"completed",content:body,municipality:"Teresina",municipality_code:"2211001"});
    expect(sqlite.prepare("SELECT classification_status FROM mentions WHERE id='not-yet'").get()).toEqual({classification_status:"failed"});
    expect(await recoveryOverview(env,"a")).toMatchObject({phase:"pilot",exposure:4,attempts:{total:1,estimate:900},
      counts:[{state:"completed",total:1},{state:"pending",total:1}]});
  }finally{vi.unstubAllGlobals();sqlite.close();}
});

it("holds uncertain charges, distinguishes errors and stops the tenant on quota denial",async()=>{
  const {env,sqlite,sent,add}=await fixture();
  try{
    add("failure",1); add("later",2);
    expect(new OpenAIHttpError(429,"rate_limit_exceeded",1000)).toMatchObject({category:"rate_limit",retryable:true});
    expect(new OpenAIHttpError(401,null,null)).toMatchObject({category:"authentication",retryable:false});
    expect(new OpenAIHttpError(503,null,null)).toMatchObject({category:"upstream_unavailable",retryable:true});
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json({error:{code:"insufficient_quota"}},{status:429})));
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent:2});
    await processHistoricalRecovery(env,sent[0]);
    await processHistoricalRecovery(env,sent[1]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT outcome,provider_status FROM historical_recovery_attempts").get())
      .toEqual({outcome:"quota",provider_status:429});
    expect(await recoveryOverview(env,"a")).toMatchObject({phase:"paused",exposure:4});
  }finally{vi.unstubAllGlobals();sqlite.close();}
});

it("refuses non-public candidates and counts the R$20 cap across a pre-existing hold",async()=>{
  const {env,sqlite,sent,add}=await fixture();
  try{
    add("private-link",1,"https://another.example.test/noticia-1");
    add("fresh",2);
    vi.stubGlobal("fetch",vi.fn());
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent:2});
    await processHistoricalRecovery(env,sent[0]);
    sqlite.exec(`INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
      VALUES ('b','openai','previous-hold',3099000,645,'PTAX:2026-12-03','obs027b-gpt54mini-standard');`);
    await processHistoricalRecovery(env,sent[1]);
    expect(fetch).not.toHaveBeenCalled();
    expect(sqlite.prepare("SELECT state,outcome FROM historical_recovery_items WHERE mention_id='private-link'").get())
      .toEqual({state:"ineligible",outcome:"public_origin_or_terms"});
    expect(await enqueueHistoricalRecovery(env,undefined,now()+700000)).toEqual({sent:0});
  }finally{vi.unstubAllGlobals();sqlite.close();}
});


it("holds a weak archive title for verification before reserving or sending the article", async () => {
  const {env, sqlite, sent, add} = await fixture();
  try {
    add("archive", 1, "https://example.test/angical-tera-rodada-dupla-pelo-campeonato-municipal");
    sqlite.prepare("UPDATE mentions SET title=? WHERE id='archive'").run("Angical - PI");
    vi.stubGlobal("fetch", vi.fn());
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent: 1});
    await processHistoricalRecovery(env, sent[0]);
    expect(fetch).not.toHaveBeenCalled();
    expect(await recoveryOverview(env, "a")).toMatchObject({exposure: 0,
      counts: [{state: "review", outcome: "source_text_unverified", total: 1}]});
  } finally {
    vi.unstubAllGlobals();
    sqlite.close();
  }
});


it("shows the metered Radar result in operations without modifying the legacy job", async () => {
  const {env, sqlite, add} = await fixture();
  try {
    add("radar-mention", 1);
    sqlite.exec(`INSERT INTO work_jobs(id,tenant_id,kind,mention_id)
      VALUES('classify:radar-mention','a','classify_mention','radar-mention');
      UPDATE historical_recovery_items SET source_mode='radar',state='completed',attempts=1
        WHERE mention_id='radar-mention';`);
    expect(await listJobs(env, "a")).toMatchObject({
      items: [{id: "classify:radar-mention", state: "completed", metered: 1, total_attempts: 1}],
      counts: [{state: "completed", count: 1}],
    });
    expect(await listJobs(env, "b")).toMatchObject({items: [], counts: []});
    expect(sqlite.prepare("SELECT state FROM work_jobs").get()).toEqual({state: "pending"});
  } finally {
    sqlite.close();
  }
});


it("removes irrelevant news from the active monitoring view while preserving the classification", async () => {
  const {env, sqlite, sent, add} = await fixture();
  try {
    add("unrelated", 1);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({
      relevant:false,kind:"news",category:"Outros",severity:"P4",confidence:.8,municipality:null,territory:null,
      sentiment:"neutral",summary:"Tema sem relação",evidence:[],riskFlags:[],requiresHumanReview:false,
    })}]}],usage:{input_tokens:300,output_tokens:120}})));
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent:1});
    await processHistoricalRecovery(env,sent[0]);
    expect(sqlite.prepare("SELECT status,classification_status FROM mentions WHERE id='unrelated'").get())
      .toEqual({status:"dismissed",classification_status:"completed"});
  } finally {
    vi.unstubAllGlobals();
    sqlite.close();
  }
});

it("automatically classifies P1 and preserves evidence and geographic bounds", async () => {
  const {env, sqlite, sent, add} = await fixture();
  try {
    Object.assign(env, {RADAR_LIVE_RSS_ENABLED:"true",RADAR_ENABLED:"true",RADAR_RELEASE_APPROVED:"true",RADAR_EGRESS:{}});
    sqlite.exec(`INSERT INTO radar_source_policy(tenant_id,source_id,municipality_code,approved_host,approval_reference,base_minutes,estimated_micros,enabled)
      VALUES ('a','site','2200509','example.test','test',60,0,1)`);
    add("amarante-pi", 1);
    add("amarante-ma", 2, "https://example.test/amarante-ma");
    const reviewEvidence = "Equipes recolheram amostras para avaliar possiveis riscos a saude.";
    const setArticle = sqlite.prepare("UPDATE mentions SET title=?,content=?,classification_status='pending' WHERE id=?");
    setArticle.run("Equipes coletam amostras em Amarante para avaliar falta de água", reviewEvidence.repeat(5), "amarante-pi");
    setArticle.run("Equipes avaliam falta de água em Amarante do Maranhão", reviewEvidence.repeat(5), "amarante-ma");
    sqlite.exec("UPDATE historical_recovery_items SET source_mode='radar' WHERE mention_id IN ('amarante-pi','amarante-ma')");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({
      relevant:true,kind:"news",category:"Qualidade da água",severity:"P1",confidence:.9,municipality:"Amarante",territory:null,
      sentiment:"neutral",summary:"Coleta de amostras para analise",evidence:[reviewEvidence],
      riskFlags:["public_health"],requiresHumanReview:true,
    })}]}],usage:{input_tokens:300,output_tokens:120}})));
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent:2});
    for (const job of sent) await processHistoricalRecovery(env, job);
    const mentions = await listMentions(env, "a", "20");
    expect(mentions).toEqual(expect.arrayContaining([
      expect.objectContaining({id:"amarante-pi",municipality:"Amarante",municipality_code:"2200509",
        category:"Qualidade da água",severity:"P1",classification_status:"completed",classification_review_reason:null}),
      expect.objectContaining({id:"amarante-ma",municipality:null,municipality_code:null,classification_status:"completed"}),
    ]));
    add("without-analysis", 3, "https://example.test/without-analysis");
    add("unsubstantiated", 4, "https://example.test/unsubstantiated");
    add("out-of-scope", 5, "https://example.test/out-of-scope");
    sqlite.exec("UPDATE mentions SET classification_status='completed' WHERE id IN ('unsubstantiated','out-of-scope')");
    const storeResult = sqlite.prepare(`INSERT INTO ai_runs(id,tenant_id,task,model,prompt_version,input_reference,output_json,status)
      VALUES (?, ?, 'classify_mention', 'fixture', 'fixture', ?, ?, 'completed')`);
    storeResult.run("forged", "a", "unsubstantiated", JSON.stringify({
      relevant:true,kind:"news",summary:"Incidente operacional",evidence:["Uma frase que não consta na fonte"],
    }));
    storeResult.run("irrelevant", "a", "out-of-scope", JSON.stringify({
      relevant:false,kind:"irrelevant",summary:"Vazamento de informações",evidence:[reference],
    }));
    storeResult.run("foreign", "b", "without-analysis", JSON.stringify({
      relevant:true,kind:"news",summary:"Resumo de outra organização",evidence:[reference],
    }));

    add("regional-tariff", 6, "https://example.test/regional-tariff");
    add("unsupported-state", 7, "https://example.test/unsupported-state");
    const setRegionalArticle = sqlite.prepare("UPDATE mentions SET title=?,content=?,classification_status='completed' WHERE id=?");
    const regionalEvidence = "A medida vale nos municípios atendidos pela concessionária.";
    setRegionalArticle.run("Tarifa terá redução no Piauí", regionalEvidence, "regional-tariff");
    setRegionalArticle.run("Tarifa terá redução", regionalEvidence, "unsupported-state");
    const regionalAnalysis = JSON.stringify({relevant:true,kind:"news",territory:"Piauí",
      summary:"A redução abrange a área atendida.",evidence:[regionalEvidence]});
    storeResult.run("regional", "a", "regional-tariff", regionalAnalysis);
    storeResult.run("unsupported", "a", "unsupported-state", regionalAnalysis);
    const intelligence = await listMentions(env, "a", "20", "intelligence");
    expect(intelligence.map((item) => item.id).sort()).toEqual(["amarante-ma", "amarante-pi", "regional-tariff", "unsupported-state"]);
    expect(intelligence).toContainEqual(expect.objectContaining({
      id:"amarante-pi",content:null,canonical_url:"https://example.test/noticia-1",
      classification_analysis:{summary:"Coleta de amostras para analise",evidence:[reviewEvidence],state:null},
    }));
    expect(intelligence).toContainEqual(expect.objectContaining({
      id:"regional-tariff",municipality:null,territory:null,
      classification_analysis:expect.objectContaining({state:"Piauí"}),
    }));
    expect(intelligence).toContainEqual(expect.objectContaining({
      id:"unsupported-state",classification_analysis:expect.objectContaining({state:null}),
    }));
    const triage = await listMentions(env, "a", "20", "triage");
    expect(triage.map((item) => item.id).sort()).toEqual(["unsubstantiated", "without-analysis"]);
    expect(triage.every((item) => item.content === null && item.classification_analysis === null)).toBe(true);
    expect(await listMentions(env, "b", "20", "intelligence")).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    sqlite.close();
  }
});

it("counts critical complaints with supporting quotes and holds invented evidence", async () => {
  const {env, sqlite, sent, add} = await fixture();
  try {
    add("grounded-critical", 1);
    add("ungrounded-critical", 2, "https://example.test/noticia-2");
    sqlite.prepare("UPDATE mentions SET title=?,published_at=datetime('now','-10 minutes'),captured_at=datetime('now','-5 minutes')").run("Falta de água em Teresina");
    const provider = (quote: string) => Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({
      relevant:true,kind:"complaint",category:"Falta de água",severity:"P1",confidence:.96,municipality:"Teresina",territory:null,
      sentiment:"negative",summary:"Moradores relatam falta de água.",evidence:[quote],riskFlags:["critical_infrastructure"],
      requiresHumanReview:true,
    })}]}],usage:{input_tokens:300,output_tokens:120}});
    vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(() => provider(reference))
      .mockImplementationOnce(() => provider("Conteúdo inexistente na fonte usada para a classificação")));
    expect(await enqueueHistoricalRecovery(env)).toEqual({sent:2});
    for (const job of sent) await processHistoricalRecovery(env, job);
    expect((await getDashboardSummary(env, "a", "30")).municipalities).toContainEqual(expect.objectContaining({
      label:"Teresina",complaints:1,hasPressureSignal:true,
    }));
    expect(sqlite.prepare("SELECT count(*) AS n FROM operational_incidents").get()).toMatchObject({n:0});
    expect(sqlite.prepare("SELECT outcome FROM historical_recovery_items WHERE mention_id='ungrounded-critical'").get())
      .toMatchObject({outcome:"evidence_unverified"});
    expect(sqlite.prepare("SELECT classification_kind FROM mentions WHERE id='ungrounded-critical'").get())
      .toMatchObject({classification_kind:null});
  } finally {
    vi.unstubAllGlobals();
    sqlite.close();
  }
});

it("classifies late article evidence within the original byte limit and honors exclusions anywhere in the article", async () => {
  const {env,sqlite,sent,add}=await fixture();
  try {
    add("late",1);
    add("excluded",2,"https://example.test/excluded-story");
    const context = "A rede e as instalações serão avaliadas após o levantamento. ".repeat(80);
    const quote = "As famílias em Teresina relatam falta de água desde a última segunda-feira.";
    const update = sqlite.prepare("UPDATE mentions SET content=? WHERE id=?");
    update.run(context + quote + " Contato (86) 99999-1234.", "late");
    update.run(quote + context + " Palpite esportivo.", "excluded");
    sqlite.exec(`INSERT INTO monitoring_terms(id,tenant_id,term,action,match_type,channels_json,status)
      VALUES ('exclude','a','palpite esportivo','exclude','phrase','["web"]','active')`);
    vi.stubGlobal("fetch",vi.fn(async (_url,init) => {
      const input=JSON.parse(String(init.body)).input as string;
      expect(input).toContain(quote);
      expect(input).not.toContain("99999");
      expect(new TextEncoder().encode(input).byteLength).toBeLessThanOrEqual(2100);
      return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({
        relevant:true,kind:"complaint",category:"Falta de água",severity:"P3",confidence:.94,municipality:"Teresina",
        territory:null,sentiment:"negative",summary:"Interrupção relatada pelas famílias.",evidence:[quote],riskFlags:[],
        requiresHumanReview:false,
      })}]}],usage:{input_tokens:300,output_tokens:100}});
    }));
    await enqueueHistoricalRecovery(env);
    for(const job of sent) await processHistoricalRecovery(env,job);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT municipality_code,classification_kind FROM mentions WHERE id='late'").get())
      .toMatchObject({municipality_code:"2211001",classification_kind:"complaint"});
    expect(sqlite.prepare("SELECT attempts,state FROM historical_recovery_items WHERE mention_id='excluded'").get())
      .toMatchObject({attempts:0,state:"ineligible"});
  } finally { vi.unstubAllGlobals(); sqlite.close(); }
});
