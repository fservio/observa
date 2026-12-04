import { expect, it, vi } from "vitest";
import { saveAISettings } from "../src/ai-settings";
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
