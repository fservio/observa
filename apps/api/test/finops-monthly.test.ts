import { createSession } from "../src/auth";
import app from "../src/index";
import { expect, it } from "vitest";
import { refreshPtax } from "../src/finops/ptax";
import { claimMeteredDispatch } from "../src/finops/dispatch";
import { testDatabase } from "./database";

function setup() {
  const { sqlite, env } = testDatabase();
  Object.assign(env,{APP_ENV:"production",FINOPS_METERED_EGRESS_ENABLED:"true",PRODUCTION_INTERNAL_ENABLED:"true",
    SHIELD_CLOUDFLARE_INGRESS:"true",WEB_ORIGIN:"https://observa.example.test"});
  sqlite.exec("INSERT INTO finops_monthly_policy VALUES('observa',40000,0,'OBS-026D')");
  return {sqlite,env};
}

it("shares the monthly balance across tenants and carries prior uncertain or pending amounts", () => {
  const {sqlite}=setup();
  try {
    sqlite.exec(`INSERT INTO finops_obligations VALUES
      ('old','a','workers',30000,'realized','older statement',0),
      ('pending','a','workers',10000,'reserved','verified hold',CAST(unixepoch('subsec')*1000 AS INTEGER));
      UPDATE finops_obligations SET state='uncertain' WHERE id='pending';
      INSERT INTO finops_recurring VALUES('plan','a','storage',25000,'2026-01',NULL,'agreement');`);
    const reserve=sqlite.prepare("INSERT INTO finops_obligations VALUES(?,?,?,?,'reserved','test',CAST(unixepoch('subsec')*1000 AS INTEGER))");
    expect(sqlite.prepare("SELECT used_cents FROM finops_monthly_balance").get()).toMatchObject({used_cents:35000});
    expect(()=>reserve.run("optional","b","other",1100)).toThrow("finops_budget_unavailable");
    expect(()=>reserve.run("over","b","workers",5001)).toThrow("finops_budget_unavailable");
    reserve.run("brl","b","workers",5000);
    expect(()=>reserve.run("full","a","workers",1)).toThrow("finops_budget_unavailable");
  } finally { sqlite.close(); }
});

it("uses official selling PTAX, refuses USD with no quote and consumes a valid hold once across a quote expiry", async () => {
  const {sqlite,env}=setup();
  try {
    const add=sqlite.prepare(`INSERT INTO ai_core_runs(tenant_id,day,request_id,state,reserved_micro_usd,charged_micro_usd,model,task,price_version,policy_version,actor_id)
      VALUES ('a','2099-01-01',?,'reserved',150000,150000,'gpt-5.4-mini-2026-03-17','briefing','fixture','fixture','user-a')`);
    expect(()=>add.run("no-rate")).toThrow("finops_rate_unavailable");
    const fixed=Date.parse("2026-12-06T21:00:00Z");
    await refreshPtax(env,fixed,async(input,init)=>{
      expect(new URL(String(input)).hostname).toBe("olinda.bcb.gov.br");
      expect(init?.redirect).toBe("manual");
      return Response.json({value:[
        {cotacaoVenda:5.6065,cotacaoCompra:5.6059,dataHoraCotacao:"2026-12-03 13:07:19.57246"},
        {cotacaoVenda:1,dataHoraCotacao:"2026-12-09 13:07:19.57246"},
      ]});
    });
    expect(sqlite.prepare("SELECT quote_day,cents_per_usd FROM finops_ptax").get()).toMatchObject({quote_day:"2026-12-03",cents_per_usd:645});
    sqlite.exec(`INSERT INTO finops_ptax VALUES('2099-01-01',0,CAST(unixepoch('subsec')*1000 AS INTEGER)+90000,5606500,645,'BCB/PTAX/USD/venda',0)`);
    add.run("valid");
    expect(sqlite.prepare("SELECT cents FROM finops_obligations").get()).toMatchObject({cents:97});
    sqlite.exec("DELETE FROM finops_ptax");
    const dispatch=()=>claimMeteredDispatch(env,"a","openai","valid");
    const claims=await Promise.allSettled([dispatch(),dispatch()]);
    expect(claims.map(c=>c.status).sort()).toEqual(["fulfilled","rejected"]);
    await expect(claimMeteredDispatch(env,"b","openai","valid")).rejects.toMatchObject({status:503});
  } finally { sqlite.close(); }
});

it("reconciles only uncertain obligations in the administrator's tenant using verified BRL", async () => {
  const {sqlite,env}=setup();
  try {
    env.SHIELD_RATE_SECRET = "isolated-finops-reconciliation-test-longer-than-32";
    sqlite.exec(`UPDATE users SET role='platform_admin' WHERE id='user-a';
      INSERT INTO finops_obligations VALUES
        ('meter:40','a','openai',7,'reserved','usage',CAST(unixepoch('subsec')*1000 AS INTEGER)),
        ('meter:41','b','openai',7,'reserved','usage',CAST(unixepoch('subsec')*1000 AS INTEGER));
      UPDATE finops_obligations SET state='uncertain';`);
    const cookie = await createSession(env,"user-a");
    const settle = (id:string) => app.fetch(new Request(env.WEB_ORIGIN+"/api/finops/reconcile",{
      method:"POST",headers:{Origin:env.WEB_ORIGIN,Cookie:"observa_session="+cookie,
        "Content-Type":"application/json","CF-Connecting-IP":"192.0.2.2"},
      body:JSON.stringify({id,cents:1,reference:"statement-line-001"}),
    }),env);
    expect((await settle("meter:41")).status).toBe(409);
    expect((await settle("meter:40")).status).toBe(200);
    expect((await settle("meter:40")).status).toBe(409);
    expect(sqlite.prepare("SELECT id,state,cents FROM finops_obligations ORDER BY id").all()).toEqual([
      {id:"meter:40",state:"realized",cents:1},{id:"meter:41",state:"uncertain",cents:7},
    ]);
  } finally { sqlite.close(); }
});
