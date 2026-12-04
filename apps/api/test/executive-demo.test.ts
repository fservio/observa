import {expect,it,vi} from "vitest";
import {createSession} from "../src/auth";
import app from "../src/index";
import {testDatabase} from "./database";
import type {CollectionMessage} from "../src/types";

const origin="http://127.0.0.1:8820";
const roles=["platform_admin","tenant_admin","technician","director","operator"] as const;

it("keeps the executive demo read-only, scoped to the tenant and disconnected from enabled integrations",async()=>{
  const {sqlite,env}=testDatabase();
  Object.assign(env,{APP_ENV:"staging",WEB_ORIGIN:origin,ENTERPRISE_DEMO:"true",SENTINEL_ENABLED:"true",RADIO_CAPTURE_ENABLED:"true",
    COLLECTION_ENABLED:"true",INSTITUTIONAL_ENABLED:"true",SHIELD_BOOTSTRAP_ENABLED:"true"});
  try{
    for(const role of roles)sqlite.prepare("INSERT INTO users(id,tenant_id,name,email,password_hash,role) VALUES (?,'a',?,?, 'dummy',?)")
      .run(role,role,role+"@example.invalid",role);
    sqlite.exec("INSERT INTO cases(id,tenant_id,title,category,severity) VALUES ('case-a','a','Caso sintético A','Falta de água','P2'),"
      +"('case-b','b','Caso sintético privado B','Falta de água','P1')");
    for(const role of roles){
      const token=await createSession(env,role);
      const get=(path:string)=>app.fetch(new Request(origin+path,{headers:{Cookie:"observa_session="+token}}),env);
      const authorized=await get("/api/cases/case-a");
      expect(authorized.status).toBe(200);
      expect(authorized.headers.get("cache-control")).toBe("no-store");
      expect((await get("/api/cases/case-b")).status).toBe(404);
      const report=await (await get("/api/reports")).text();
      expect(report).not.toContain("Caso sintético privado B");
      expect(report).toContain("Demonstração executiva com dados sintéticos.");
      expect(await (await get("/api/auth/me")).json()).toMatchObject({user:{role,executiveDemo:true,canApprove:false}});
      for(const path of ["/api/institutional/cities","/api/sentinel/inbox","/api/operations/jobs","/api/settings/openai"])
        expect((await get(path)).status).toBe(404);
      for(const path of ["/api/collection/run","/api/auth/bootstrap","/api/ai/classify","/api/internal/radio/ingest"]){
        const response=await app.fetch(new Request(origin+path,{method:"POST",headers:{Origin:origin,
          Cookie:"observa_session="+token,"Content-Type":"application/json"},body:"{}"}),env);
        expect(response.status).toBe(path==="/api/auth/bootstrap"?403:404);
      }
      expect((await app.fetch(new Request("https://example.invalid/api/health"),env)).status).toBe(404);
    }
    const ctx={waitUntil:vi.fn()} as unknown as ExecutionContext;
    await app.scheduled({cron:"*/5 * * * *"} as ScheduledController,env,ctx);
    expect(ctx.waitUntil).not.toHaveBeenCalled();
    const retryAll=vi.fn(),ack=vi.fn();
    await app.queue({queue:"observa-collection",messages:[{body:{kind:"collect_source"},ack}],retryAll} as unknown as MessageBatch<CollectionMessage>,env);
    expect(retryAll).toHaveBeenCalledWith({delaySeconds:60});
    expect(ack).not.toHaveBeenCalled();
  }finally{sqlite.close();}
});
