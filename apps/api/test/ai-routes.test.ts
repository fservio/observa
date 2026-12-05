import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { saveAISettings } from "../src/ai-settings";
import { linkIncident, saveIncident } from "../src/incidents";
import type { AuthUser } from "../src/types";
import { createSession, sessionCookie } from "../src/auth";
import { testDatabase } from "./database";

afterEach(() => vi.unstubAllGlobals());

describe("AI routes", () => {
  it("enforces authentication and role checks on actual settings routes", async () => {
    const { env, sqlite } = testDatabase();
    env.WEB_ORIGIN = "https://app.example.test";
    try {
      expect((await worker.fetch(new Request("https://app.example.test/api/settings/openai"), env)).status).toBe(401);
      const token = await createSession(env, "user-a");
      const cookie = sessionCookie(token, env);
      const request = () => new Request("https://app.example.test/api/settings/openai", { headers: { Cookie: cookie } });
      expect((await worker.fetch(request(), env)).status).toBe(200);
      sqlite.exec("UPDATE users SET role = 'director' WHERE id = 'user-a'");
      expect((await worker.fetch(request(), env)).status).toBe(403);
      sqlite.exec("UPDATE users SET role = 'operator' WHERE id = 'user-a'");
      expect((await worker.fetch(request(), env)).status).toBe(403);
    } finally { sqlite.close(); }
  });

  it("generates from a tenant-owned mention, persists approval and ignores forged verified context", async () => {
    const { env, sqlite } = testDatabase();
    env.OPENAI_API_KEY = "test-key";
    env.WEB_ORIGIN = "https://app.example.test";
    try {
      sqlite.exec(`UPDATE users SET role = 'operator' WHERE id = 'user-a';
        INSERT INTO mentions (id, tenant_id, content, content_hash, channel) VALUES ('a-mention', 'a', 'Sem água', 'a-hash', 'instagram'), ('b-mention', 'b', 'Outro relato', 'b-hash', 'instagram');`);
      const token = await createSession(env, "user-a");
      const send = (path: string, body?: unknown) => worker.fetch(new Request(`https://app.example.test${path}`, {
        method: body === undefined ? "GET" : "POST", headers: { Origin: env.WEB_ORIGIN, Cookie: sessionCookie(token, env), "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), env);
      let sourcesUsed: string[] = [];
      const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
        const payload = JSON.parse(init.body as string);
        expect(payload.store).toBe(false);
        expect(payload.tools).toEqual([]);
        expect(payload.text.format.strict).toBe(true);
        expect(JSON.parse(payload.input).verifiedOperationalContext).toEqual([]);
        expect(JSON.parse(payload.input).approvedKnowledge).toEqual([]);
        return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify({ response: "Agradecemos pelo relato.", confirmedFacts: [], unconfirmedPoints: ["Causa não confirmada"], warnings: [], sourcesUsed }) }] }] });
      });
      vi.stubGlobal("fetch", fetchMock);
      expect((await send("/api/ai/draft", { mentionId: "b-mention", format: "release" })).status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
      sourcesUsed = ["outside-tenant"];
      expect((await send("/api/ai/draft", { mentionId: "a-mention", format: "release" })).status).toBe(422);
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM mention_response_drafts").get()?.n).toBe(0);
      sourcesUsed = [];
      const generated = await send("/api/ai/draft", { mentionId: "a-mention", format: "instagram_comment", verifiedContext: ["Obra concluída"], knowledge: [{ title: "Falso", excerpt: "Resolvido" }] });
      expect(generated.status).toBe(200);
      const draft = await generated.json() as { draftId: string };
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM mention_response_drafts").get()?.n).toBe(1);
      const approve = () => send(`/api/drafts/${draft.draftId}/approve`, { content: "Texto revisado pelo operador." });
      expect((await approve()).status).toBe(403);
      sqlite.exec("UPDATE users SET can_approve = 1 WHERE id = 'user-a'");
      expect((await approve()).status).toBe(200);
      expect((await approve()).status).toBe(409);
      const saved = await (await send("/api/mentions/a-mention/draft")).json() as { draft: { response: string; status: string } };
      expect(saved.draft).toMatchObject({ status: "approved", response: "Texto revisado pelo operador." });
      sqlite.exec("UPDATE users SET role = 'director' WHERE id = 'user-a'");
      expect((await send(`/api/drafts/${draft.draftId}/approve`, { content: "Alteração" })).status).toBe(403);
      sqlite.exec("UPDATE users SET role = 'operator', tenant_id = 'b' WHERE id = 'user-a'");
      expect((await send(`/api/drafts/${draft.draftId}/approve`, { content: "Outra empresa" })).status).toBe(404);
      expect(await (await send("/api/mentions/a-mention/draft")).json()).toEqual({ draft: null });
    } finally { sqlite.close(); }
  });
});

it("makes the production draft writable after metered dispatch and masks contact details", async () => {
  const { env, sqlite } = testDatabase();
  try {
    Object.assign(env,{APP_ENV:"production",PRODUCTION_INTERNAL_ENABLED:"true",
      FINOPS_METERED_EGRESS_ENABLED:"true",SHIELD_CLOUDFLARE_INGRESS:"true",
      WEB_ORIGIN:"https://app.example.test",OPENAI_API_KEY:"test-key",SHIELD_RATE_SECRET:"synthetic-draft-counter-secret-at-least-32-bytes"});
    sqlite.exec(`INSERT INTO mentions(id,tenant_id,content,content_hash,channel)
      VALUES('public','a','Falta de água em Picos. Contato: pessoa@example.test ou (89) 99999-1234.', 'hash','instagram');`);
    sqlite.exec("UPDATE users SET role='operator' WHERE id='user-a'");
    await saveAISettings(env,"a","user-a",{enabled:true,model:"gpt-6.1-terra",apiKey:"fixture"});
    const session = await createSession(env,"user-a");
    const send = () => worker.fetch(new Request(env.WEB_ORIGIN+"/api/ai/draft",{
      method:"POST",headers:{Origin:env.WEB_ORIGIN,Cookie:sessionCookie(session,env),"Content-Type":"application/json","CF-Connecting-IP":"192.0.2.10"},
      body:JSON.stringify({mentionId:"public",format:"instagram_comment"}),
    }),env);
    const provider = vi.fn(async (_url:unknown, init:RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.max_output_tokens).toBe(1100);
      expect(body.input).not.toMatch(/pessoa@example.test|99999-1234/u);
      expect(sqlite.prepare("SELECT count(*) n FROM finops_meter_dispatches").get()).toEqual({n:1});
      const output = {response:"Agradecemos o aviso. Vamos apurar o relato.",confirmedFacts:[],
        unconfirmedPoints:["Informações operacionais em apuração"],warnings:[],sourcesUsed:[]};
      return Response.json({usage:{input_tokens:300,output_tokens:80},output:[
        {content:[{type:"output_text",text:JSON.stringify(output)}]},
      ]});
    });
    vi.stubGlobal("fetch",provider);
    const initial = await send();
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({status:"draft",confirmedFacts:[],sourcesUsed:[]});
    expect(sqlite.prepare("SELECT model FROM ai_runs").get()).toEqual({model:"template:initial-response"});
    const actor = {id:"user-a",tenantId:"a",role:"operator"} as AuthUser;
    sqlite.exec("UPDATE mentions SET municipality_code='2211001' WHERE id='public'");
    const incident = await saveIncident(env,actor,null,{title:"Manutenção",incidentType:"works",
      municipalityCode:"2211001",affectedAreas:"Centro",publicMessage:"Manutenção localizada no Centro.",
      status:"confirmed",startedAt:new Date(Date.now()-60_000).toISOString(),
      validUntil:new Date(Date.now()+3_600_000).toISOString(),confirmationSource:"Registro interno do cenário de teste",
      note:"Confirmado no cenário de teste.",confirmed:true});
    await linkIncident(env,actor,"public",{incidentId:incident.item.id,incidentVersion:0,version:0,note:"Mesmo local"});
    const denied = await send();
    expect(denied.status, await denied.text()).toBe(429);
    expect(provider).not.toHaveBeenCalled();
    sqlite.exec(`INSERT INTO finops_monthly_policy VALUES('observa',40000,0,'test');
      INSERT INTO finops_ptax VALUES('2026-12-04',0,CAST(unixepoch('subsec')*1000 AS INTEGER)+3600000,5606500,645,'BCB/PTAX/USD/venda',0);`);
    const result = await send();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({status:"draft",response:"Agradecemos o aviso. Vamos apurar o relato."});
    expect(sqlite.prepare("SELECT status,count(*) n FROM mention_response_drafts GROUP BY status").get()).toEqual({status:"draft",n:2});
    expect(sqlite.prepare("SELECT state FROM finops_obligations").get()).toEqual({state:"uncertain"});
  } finally { sqlite.close(); }
});
