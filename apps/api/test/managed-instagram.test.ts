import { expect, it, vi } from "vitest";
import { saveSharedScrapfly } from "../src/credentials";
import { dispatchJobs, executeJob } from "../src/jobs";
import { scheduleManagedInstagram } from "../src/managed-instagram";
import type { CollectionMessage } from "../src/types";
import { testDatabase } from "./database";

it("runs an explicitly authorized Instagram pilot once with a reservation while legacy collection stays paused", async () => {
  const { env, sqlite } = testDatabase();
  try {
    const sent: CollectionMessage[] = [];
    Object.assign(env, { APP_ENV: "production", PRODUCTION_INTERNAL_ENABLED: "true", FINOPS_METERED_EGRESS_ENABLED: "true",
      SHIELD_CLOUDFLARE_INGRESS: "true", COLLECTION_ENABLED: "false", WEB_ORIGIN: "https://observa.example.test",
      COLLECTION_QUEUE: { send: async (item: CollectionMessage) => { sent.push(item); } } });
    sqlite.exec(`INSERT INTO sources(id,tenant_id,type,provider,name,status,base_url) VALUES
      ('pilot','a','instagram','scrapfly','Portal','active','https://www.instagram.com/pilot/');
      INSERT INTO monitoring_terms(id,tenant_id,term,action,match_type,channels_json,status) VALUES
      ('water','a','falta de Ã¡gua','include','phrase','["instagram"]','active');
      INSERT INTO finops_monthly_policy VALUES('observa',40000,0,'OBS-026D');
      INSERT INTO finops_ptax VALUES('2026-12-04',0,CAST(unixepoch('subsec')*1000 AS INTEGER)+3600000,5606500,645,'BCB/PTAX/USD/venda',0);
      INSERT INTO managed_instagram_program VALUES('a','pilot','pilot');`);
    await saveSharedScrapfly(env,"a","user-a",{apiKey:"fixture"});
    const caption = "Moradores de Teresina relatam falta de Ã¡gua na rede de abastecimento desde a manhÃ£.";
    const profile = '<script type="application/json">' + JSON.stringify({ shortcode:"TESTIG01", caption:{text:caption}, user:{username:"pilot"}, taken_at: Math.trunc(Date.now()/1000)-3600 }) + '</script>';
    vi.stubGlobal("fetch",vi.fn(async (url: URL, options: RequestInit) => {
      expect(options.redirect).toBe("manual");
      expect(url.hostname).toBe("api.scrapfly.io");
      expect(url.searchParams.get("correlation_id")).toMatch(/^[a-f0-9]{24}$/);
      expect(url.searchParams.get("cost_budget")).toBe("55");
      expect(sqlite.prepare("SELECT count(*) AS n FROM finops_meter_dispatches").get()).toEqual({n:1});
      return Response.json({result:{content:profile},context:{cost:12}});
    }));
    await scheduleManagedInstagram(env,"a");
    await scheduleManagedInstagram(env,"a");
    expect(await dispatchJobs(env,"a")).toMatchObject({sent:1});
    await executeJob(env,sent[0]!);
    await executeJob(env,sent[0]!);
    expect(fetch).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT status,mentions_created FROM collection_runs").get()).toEqual({ status:"completed",mentions_created:1 });
    expect(sqlite.prepare("SELECT state FROM finops_obligations").get()).toEqual({ state:"uncertain" });
    expect(sqlite.prepare("SELECT channel FROM mentions").get()).toEqual({ channel:"instagram" });
  } finally { vi.unstubAllGlobals();sqlite.close(); }
});

it("retries only failed public profiles once and reuses verified captions from the public embed",async()=>{
  const {env,sqlite}=testDatabase();
  try {
    Object.assign(env,{APP_ENV:"production",PRODUCTION_INTERNAL_ENABLED:"true",FINOPS_METERED_EGRESS_ENABLED:"true",
      SHIELD_CLOUDFLARE_INGRESS:"true",WEB_ORIGIN:"https://observa.example.test",COLLECTION_ENABLED:"false"});
    sqlite.exec(`INSERT INTO sources(id,tenant_id,type,provider,name,status,base_url)
      VALUES('profile','a','instagram','scrapfly','Perfil','error','https://www.instagram.com/profile/');
      INSERT INTO collection_runs(id,tenant_id,trigger_type,status,source_count) VALUES('original','a','scheduled','failed',1);
      INSERT INTO work_jobs(id,tenant_id,kind,source_id,run_id,trigger_type,state)
        VALUES('instagram-managed:old:profile','a','collect_source','profile','original','scheduled','failed');
      INSERT INTO collection_usage(id,tenant_id,run_id,source_id,provider,request_count,metadata_json)
        VALUES('prior','a','original','profile','scrapfly',1,'{"httpStatus":200,"outcome":"success"}');
      INSERT INTO finops_monthly_policy VALUES('observa',40000,0,'test');
      INSERT INTO finops_ptax VALUES('2026-12-04',0,CAST(unixepoch('subsec')*1000 AS INTEGER)+3600000,5606500,645,'BCB/PTAX/USD/venda',0);
      INSERT INTO managed_instagram_program VALUES('a','running',NULL);
      INSERT INTO monitoring_terms(id,tenant_id,term,action) VALUES('water','a','sem água','include');`);
    await saveSharedScrapfly(env,"a","user-a",{apiKey:"fixture"});
    expect(await scheduleManagedInstagram(env,"b",true)).toEqual({queued:0});
    expect(await scheduleManagedInstagram(env,"a",true)).toEqual({queued:1});
    expect(await scheduleManagedInstagram(env,"a",true)).toEqual({queued:0});
    const item=sqlite.prepare("SELECT id FROM work_jobs WHERE id LIKE 'instagram-managed:recovery:%'").get()!.id as string;
    const read=vi.fn(async(url:URL)=>{
      expect(url.searchParams.get("url")).toBe("https://www.instagram.com/profile/embed/");
      return Response.json({result:{content:'<script type="application/json">'+JSON.stringify({code:'PUBLIC1',caption:{text:'Moradores relatam ficar sem água em Cocal.'},user:{username:'profile'}})+'</script>'},context:{cost:8}});
    });
    vi.stubGlobal("fetch",read);
    await executeJob(env,{kind:"collect_source",jobId:item,tenantId:"a",runId:item,sourceId:"profile",triggerType:"scheduled"});
    expect(read).toHaveBeenCalledOnce();
    expect(sqlite.prepare("SELECT status FROM sources WHERE id='profile'").get()?.status).toBe("active");
    expect(sqlite.prepare("SELECT status,mentions_created FROM collection_runs WHERE id=?").get(item)).toMatchObject({status:"completed",mentions_created:1});
  } finally {vi.unstubAllGlobals();sqlite.close();}
});
