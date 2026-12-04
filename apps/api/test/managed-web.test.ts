import { expect, it, vi } from "vitest";
import { saveAISettings } from "../src/ai-settings";
import { saveSharedScrapfly } from "../src/credentials";
import { dispatchJobs, executeJob } from "../src/jobs";
import { scheduleManagedWeb } from "../src/managed-web";
import type { CollectionMessage } from "../src/types";
import { testDatabase } from "./database";

it("runs a metered general search once and preserves citations as candidates", async () => {
  const { env, sqlite } = testDatabase();
  try {
    const sent: CollectionMessage[] = [];
    Object.assign(env, {APP_ENV:"production",PRODUCTION_INTERNAL_ENABLED:"true",
      FINOPS_METERED_EGRESS_ENABLED:"true",SHIELD_CLOUDFLARE_INGRESS:"true",COLLECTION_ENABLED:"false",
      WEB_ORIGIN:"https://observa.example.test",COLLECTION_QUEUE:{send:async (job:CollectionMessage)=>{sent.push(job);}}});
    await saveAISettings(env,"a","user-a",{enabled:true,model:"gpt-5.4-mini",apiKey:"fixture"});
    sqlite.exec(`INSERT INTO sources(id,tenant_id,type,provider,name,status) VALUES('general','a','website','openai','Busca Geral','active');
      INSERT INTO monitoring_terms(id,tenant_id,term,action,match_type,channels_json,status) VALUES
      ('water','a','falta de Ã¡gua','include','phrase','["all"]','active');
      INSERT INTO finops_monthly_policy VALUES('observa',40000,0,'OBS-026D');
      INSERT INTO finops_ptax VALUES('2026-12-04',0,CAST(unixepoch('subsec')*1000 AS INTEGER)+3600000,5606500,645,'BCB/PTAX/USD/venda',0);
      INSERT INTO managed_web_program VALUES('a',1);`);
    vi.stubGlobal("fetch",vi.fn(async (url:string, init:RequestInit) => {
      expect(url).toBe("https://api.openai.com/v1/responses");
      expect(JSON.parse(String(init.body))).toMatchObject({model:"gpt-5.4-mini-2026-03-17",max_tool_calls:2});
      expect(sqlite.prepare("SELECT count(*) AS n FROM finops_meter_dispatches").get()).toEqual({n:1});
      return Response.json({status:"completed",usage:{input_tokens:300,output_tokens:100},output:[
        {type:"web_search_call",status:"completed",action:{sources:[{url:"https://www.pi.gov.br/noticia-sobre-abastecimento",title:"Abastecimento no PiauÃ­"}]}}
      ]});
    }));
    await scheduleManagedWeb(env,"a");
    await scheduleManagedWeb(env,"a");
    expect(await dispatchJobs(env,"a")).toMatchObject({sent:1});
    await executeJob(env,sent[0]!);
    await executeJob(env,sent[0]!);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT status FROM collection_runs").get()).toEqual({status:"completed"});
    expect(sqlite.prepare("SELECT status FROM web_discoveries").get()).toEqual({status:"pending"});
    expect(sqlite.prepare("SELECT count(*) n FROM mentions").get()).toEqual({n:0});
    expect(sqlite.prepare("SELECT state FROM finops_obligations").get()).toEqual({state:"uncertain"});
  } finally { vi.unstubAllGlobals();sqlite.close(); }
});

it.each(["running", "paused"])("hands verified Instagram links to Scrapfly only with program %s", async (mode) => {
  const { env, sqlite } = testDatabase();
  try {
    const sent: CollectionMessage[] = [];
    Object.assign(env, {APP_ENV:"production",PRODUCTION_INTERNAL_ENABLED:"true",FINOPS_METERED_EGRESS_ENABLED:"true",
      SHIELD_CLOUDFLARE_INGRESS:"true",COLLECTION_ENABLED:"false",WEB_ORIGIN:"https://observa.example.test",
      COLLECTION_QUEUE:{send:async (job:CollectionMessage)=>{sent.push(job);}}});
    await saveAISettings(env,"a","user-a",{enabled:true,model:"gpt-5.4-mini",apiKey:"fixture"});
    await saveSharedScrapfly(env,"a","user-a",{apiKey:"fixture"});
    sqlite.exec(`INSERT INTO sources(id,tenant_id,type,provider,name,status,base_url) VALUES
      ('emissora','a','instagram','scrapfly','Emissora','active','https://www.instagram.com/emissora/');
      INSERT INTO sources(id,tenant_id,type,provider,name,status,config_json) VALUES
      ('hybrid','a','website','openai','Busca Instagram','active',
       '{"target":"instagram","automatic":true,"scrapflySourceId":"emissora","maxTermsPerRun":2}');
      INSERT INTO monitoring_terms(id,tenant_id,term,action,match_type,channels_json,status) VALUES
      ('sand','a','água com areia','include','phrase','["all"]','active'),
      ('water','a','falta de água','include','phrase','["instagram"]','active');
      INSERT INTO finops_monthly_policy VALUES('observa',40000,0,'OBS-026D');
      INSERT INTO finops_ptax VALUES('2026-12-04',0,CAST(unixepoch('subsec')*1000 AS INTEGER)+3600000,5606500,645,'BCB/PTAX/USD/venda',0);
      INSERT INTO managed_web_program VALUES('a',1);
      INSERT INTO managed_instagram_program VALUES('a','${mode}',NULL);`);
    const publicPost = "https://www.instagram.com/p/TESTHYBRID/";
    const html = '<script type="application/json">' + JSON.stringify({
      shortcode:"TESTHYBRID",caption:{text:"Moradores relatam falta de água na rede pública em Teresina, Piauí."},
      user:{username:"emissora"},taken_at:Math.trunc(Date.now()/1000)-600,
    }) + '</script>';
    vi.stubGlobal("fetch",vi.fn(async (url: string | URL, init: RequestInit) => {
      const host = new URL(url).hostname;
      if (host === "api.openai.com") {
        const search = JSON.parse(String(init.body));
        expect(JSON.parse(search.input)).toMatchObject({profiles:["emissora"],terms:[{term:"falta de água"},{term:"água com areia"}]});
        return Response.json({status:"completed",usage:{input_tokens:300,output_tokens:100},output:[
          {type:"web_search_call",status:"completed",action:{sources:[{url:publicPost,title:"Relato"}]}},
        ]});
      }
      expect(host).toBe("api.scrapfly.io");
      expect(new URL(url).searchParams.get("url")).toBe(publicPost);
      expect(new URL(url).searchParams.get("cost_budget")).toBe("55");
      expect(sqlite.prepare("SELECT count(*) n FROM finops_meter_dispatches").get()).toEqual({n:2});
      return Response.json({result:{content:html},context:{cost:30}});
    }));
    await scheduleManagedWeb(env,"a");
    await dispatchJobs(env,"a");
    expect(sent).toHaveLength(1);
    await executeJob(env,sent[0]!);
    await executeJob(env,sent[0]!);
    const enabled = mode === "running";
    expect(fetch).toHaveBeenCalledTimes(enabled ? 2 : 1);
    expect(sqlite.prepare("SELECT status FROM web_discoveries").get()).toEqual({status:enabled ? "accepted" : "pending"});
    expect(sqlite.prepare("SELECT channel,canonical_url FROM mentions").get()).toEqual(enabled ? {channel:"instagram",canonical_url:publicPost} : undefined);
    expect(sqlite.prepare("SELECT count(*) n FROM managed_capture_evidence").get()).toEqual({n:enabled ? 1 : 0});
    expect(sqlite.prepare("SELECT count(*) n FROM finops_obligations WHERE state='reserved'").get()).toEqual({n:0});
  } finally { vi.unstubAllGlobals();sqlite.close(); }
});
