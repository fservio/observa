import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import worker from "../src/index";
import { MODELS } from "../src/ai-core/config";
import { D1Ledger } from "../src/ai-core/ledger";
import { testDatabase } from "./database";

afterEach(() => vi.unstubAllGlobals());
const origin = "https://obs.example.test";
const publicMessage = "Manutenção está em execução no bairro Centro. E-mail contato@example.test.";
const clean = "Manutenção está em execução no bairro Centro. E-mail [e-mail omitido].";
const model = MODELS[0].id;
type DB = ReturnType<typeof testDatabase>;

function seed({ env, sqlite }: DB) {
  Object.assign(env, { APP_ENV: "staging", WEB_ORIGIN: origin, AI_CORE_ENABLED: "true", SHIELD_CLOUDFLARE_INGRESS: "true",
    SHIELD_RATE_SECRET: "automated-test-secret-not-real-32-bytes", OPENAI_API_KEY: "test-only" });
  sqlite.exec(`UPDATE users SET role = 'platform_admin' WHERE id = 'user-a';
    INSERT INTO users (id, tenant_id, name, email, password_hash, role) VALUES ('user-b','b','Teste B','b@example.test','fixture','platform_admin');
    INSERT INTO mentions (id, tenant_id, content, content_hash, channel, municipality_code) VALUES
     ('mention-a','a','Nome Privado e texto interno','hash-a','rss','2211001'),
     ('mention-b','b','Relato de outro tenant','hash-b','rss','2211001');`);
  const incident = sqlite.prepare(`INSERT INTO operational_incidents (id, tenant_id, title, incident_type, municipality,
    municipality_code, status, started_at, public_message, valid_until, confirmed_by, confirmed_at, created_by)
    VALUES (?, ?, 'Não enviar título', 'interruption', 'Teresina', '2211001', 'confirmed', datetime('now'),
      ?, datetime('now','+1 day'), ?, datetime('now'), ?)`);
  incident.run("incident-a", "a", publicMessage, "user-a", "user-a");
  incident.run("incident-b", "b", "Manutenção com dados da outra organização.", "user-b", "user-b");
  const link = sqlite.prepare("INSERT INTO mention_incident_links (mention_id, incident_id, tenant_id, updated_by) VALUES (?, ?, ?, ?)");
  link.run("mention-a", "incident-a", "a", "user-a");
  link.run("mention-b", "incident-b", "b", "user-b");
  sqlite.prepare("INSERT INTO ai_core_tenant_settings VALUES ('a',1,200000,?,?, 'user-a', CURRENT_TIMESTAMP)").run(model, MODELS[0].id);
}
function dispatch(env: DB["env"], token: string, path: string, method = "GET", body?: unknown, site = origin) {
  return worker.fetch(new Request(origin + path, { method, headers: { Origin: site, Cookie: "observa_session=" + token,
    "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.10" }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
}
const root = "/api/ai-core";
const input = (more = {}) => ({ task: "briefing", query: "manutenção EXT_PRIVATE_marker", mentionId: "mention-a",
  nonce: crypto.randomUUID(), expectedUser: "user-a", expectedTenant: "a", ...more });
const response = (body: unknown, chosen = model) => Response.json({ id: "resp_synthetic",
  model: chosen, service_tier: "default", status: "completed", usage: { input_tokens: 1200, output_tokens: 180 },
  output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(body) }] }],
});
const answer = (quote = clean, version = "1:1") => ({
  claims: [{ kind: "confirmed", text: quote, refs: [{ id: "incident-a", version, quote }] }], nextSteps: [], gaps: [], draft: "",
});

describe("AI Core pilot", () => {
  it("validates scoped sources and versions, limits egress and rechecks the evidence", async () => {
    const db = testDatabase(); const { env, sqlite } = db;
    try {
      seed(db);
      const token = await createSession(env, "user-a");
      const version = sqlite.prepare(`SELECT i.version || ':' || l.version AS value FROM operational_incidents i
        JOIN mention_incident_links l ON l.incident_id = i.id WHERE i.id='incident-a'`).get()!.value as string;
      const transport = vi.fn(async (url: string, options: RequestInit) => {
        expect(url).toBe("https://api.openai.com/v1/responses");
        const payload = JSON.parse(String(options.body));
        expect(payload.tools).toEqual([]);
        expect(payload.store).toBe(false);
        expect(payload.text.format.strict).toBe(true);
        expect(payload.input).toContain("[e-mail omitido]");
        for (const denied of ["EXT_PRIVATE_marker", "Nome Privado", "contato@example.test", "Não enviar título", "incident-b"]) {
          expect(payload.input).not.toContain(denied);
        }
        return response(answer(clean, version));
      });
      vi.stubGlobal("fetch", transport);
      expect((await dispatch(env, token, root + "/generate", "POST", input({ mentionId: "mention-b" }))).status).toBe(422);
      expect((await dispatch(env, token, root + "/generate", "POST", input({ expectedTenant: "b" }))).status).toBe(403);
      expect((await dispatch(env, token, root + "/generate", "POST", input({ evidence: ["invented"] }))).status).toBe(400);
      expect((await dispatch(env, token, root + "/generate", "POST", input(), "https://foreign.example.test")).status).toBe(403);
      expect(transport).not.toHaveBeenCalled();
      const envelope = input();
      const success = await dispatch(env, token, root + "/generate", "POST", envelope);
      expect(success.status, await success.clone().text()).toBe(200);
      expect(await success.json()).toMatchObject({ requiresHumanReview: true, estimatedMicroUsd: 2100, model });
      expect((await dispatch(env, token, root + "/generate", "POST", envelope)).status).toBe(409);
      expect(transport).toHaveBeenCalledTimes(1);
      expect((await dispatch(env, token, root + "/evidence/mention-b/incident-b?version=" + version)).status).toBe(404);
      expect((await dispatch(env, token, root + "/evidence/mention-a/incident-a?version=" + version)).status).toBe(200);
      sqlite.exec("UPDATE operational_incidents SET version = version + 1 WHERE id = 'incident-a'");
      expect((await dispatch(env, token, root + "/evidence/mention-a/incident-a?version=" + version)).status).toBe(404);
      const stale = await dispatch(env, token, root + "/generate", "POST", input());
      expect(stale.status).toBe(422);
      expect(sqlite.prepare("SELECT SUM(charged_micro_usd) AS n FROM ai_core_runs").get()?.n).toBe(4200);
      const refreshedVersion = sqlite.prepare(`SELECT i.version || ':' || l.version AS value FROM operational_incidents i
        JOIN mention_incident_links l ON l.incident_id = i.id WHERE i.id='incident-a'`).get()!.value as string;
      transport.mockImplementationOnce(async () => {
        sqlite.exec("UPDATE operational_incidents SET version = version + 1 WHERE id = 'incident-a'");
        return response(answer(clean, refreshedVersion));
      });
      expect((await dispatch(env, token, root + "/generate", "POST", input())).status).toBe(409);
      expect(sqlite.prepare("SELECT SUM(charged_micro_usd) AS n FROM ai_core_runs").get()?.n).toBe(6300);
      sqlite.exec("UPDATE operational_incidents SET valid_until = datetime('now','-1 hour')");
      expect((await dispatch(env, token, root + "/generate", "POST", input())).status).toBe(422);
      expect(transport).toHaveBeenCalledTimes(3);
      const tokens = sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE metadata_json LIKE '%EXT_PRIVATE_marker%'").get();
      expect(tokens?.n).toBe(0);
    } finally { sqlite.close(); }
  });


  it("analyses the selected public report without an incident and validates its citation", async () => {
    const db = testDatabase();
    const { env, sqlite } = db;
    try {
      seed(db);
      sqlite.exec(`DELETE FROM mention_incident_links WHERE mention_id='mention-a';
        INSERT INTO sources (id,tenant_id,type,provider,name,base_url) VALUES ('news','a','news_portal','direct','Portal','https://portal.example.test/');
        UPDATE mentions SET source_id='news',channel='web',title='Falta de água em Parnaíba',canonical_url='https://portal.example.test/noticia',
          content='Moradores relataram falta de água por vários dias. Nome Privado',classification_status='completed',
          classification_kind='complaint',relevance_score=.95,
          classification_evidence_json=json_array('Moradores relataram falta de água por vários dias.','Trecho forjado que não aparece na fonte.')
          WHERE id='mention-a';
        INSERT INTO historical_recovery_items(tenant_id,mention_id,position,content_hash,state,outcome,source_mode)
          VALUES('a','mention-a',1,'hash-a','completed','classified','radar');`);
      sqlite.prepare("UPDATE mentions SET content = ? || content WHERE id='mention-a'").run("Dados da publicação. ".repeat(220));
      const token = await createSession(env,"user-a");
      const tenantB = await createSession(env,"user-b");
      const lookup=(session:string,query:string)=>dispatch(env,session,"/api/semantic/mentions","POST",{query});
      expect(await (await lookup(token,"parnaiba")).json()).toMatchObject({items:[{mentionId:"mention-a",
        text:"Moradores relataram falta de água por vários dias.",source:"Portal",url:"https://portal.example.test/noticia"}]});
      expect(await (await lookup(token,"reclamacoes")).json()).toMatchObject({items:[{mentionId:"mention-a"}]});
      expect(await (await lookup(tenantB,"Parnaíba")).json()).toMatchObject({items:[]});
      expect(await (await lookup(token,"forjado")).json()).toMatchObject({items:[]});
      expect((await dispatch(env,tenantB,"/api/semantic/mentions/mention-a")).status).toBe(404);
      expect(await (await dispatch(env,token,"/api/semantic/mentions/mention-a")).json()).toMatchObject({id:"mention-a"});
      const transport = vi.fn(async (_url: string, options: RequestInit) => {
        const envelope = JSON.parse(JSON.parse(String(options.body)).input);
        const [evidence] = envelope.evidence;
        expect(envelope.evidence).toEqual([{
          id:"report-mention-a",version:expect.stringMatching(/^[a-f0-9]{64}$/u),kind:"public_report",
          text:"Moradores relataram falta de água por vários dias.",
        }]);
        expect(JSON.stringify(envelope)).not.toMatch(/EXT_PRIVATE_marker|Nome Privado|Trecho forjado|portal\.example\.test/u);
        return response({claims:[{kind:"reported",text:"Moradores relataram falta de água.",
          refs:[{id:evidence.id,version:evidence.version,quote:evidence.text}]}],nextSteps:[],gaps:["Sem registro operacional vinculado."],draft:""});
      });
      vi.stubGlobal("fetch",transport);
      const result = await dispatch(env,token,root+"/generate","POST",input());
      expect(result.status,await result.clone().text()).toBe(200);
      const data = await result.json() as {sources: Array<{id:string;version:string;kind:string}>};
      expect(data.sources).toEqual([{id:"report-mention-a",version:expect.any(String),kind:"public_report"}]);
      const path = root+"/evidence/mention-a/"+data.sources[0].id+"?version="+data.sources[0].version;
      expect(await (await dispatch(env,token,path)).json()).toMatchObject({kind:"public_report",url:"https://portal.example.test/noticia"});
      expect((await dispatch(env,tenantB,path)).status).toBe(403);
      sqlite.exec("UPDATE mentions SET content_hash='other' WHERE id='mention-a'");
      expect((await dispatch(env,token,path)).status).toBe(404);
      expect(await (await lookup(token,"Parnaíba")).json()).toMatchObject({items:[]});
      expect((await dispatch(env,token,root+"/generate","POST",input())).status).toBe(422);
      expect(transport).toHaveBeenCalledOnce();
    } finally { sqlite.close(); }
  });

  it("separates known rejected usage, uncertain charges and traceable one-time reconciliation", async () => {
    const db = testDatabase(); const { env, sqlite } = db;
    try {
      seed(db);
      const token = await createSession(env, "user-a");
      const tenantB = await createSession(env, "user-b");
      const transport = vi.fn<typeof fetch>()
        .mockRejectedValueOnce(new DOMException("private stack", "TimeoutError"))
        .mockResolvedValueOnce(Response.json({ model, service_tier: "default", status: "incomplete",
          usage: { input_tokens: 1200, output_tokens: 180 } }))
        .mockResolvedValueOnce(Response.json({ model, service_tier: "default", status: "completed",
          usage: { input_tokens: 1200, output_tokens: 180 }, output: [{ type: "message", content: [{ type: "refusal" }] }] }));
      vi.stubGlobal("fetch", transport);
      const start = performance.now();
      for (const status of [504, 502, 422]) expect((await dispatch(env, token, root + "/generate", "POST", input())).status).toBe(status);
      expect(transport).toHaveBeenCalledTimes(3);
      const rows = sqlite.prepare("SELECT * FROM ai_core_runs ORDER BY rowid").all();
      expect(rows.map(row => row.state)).toEqual(["unknown", "settled", "settled"]);
      expect(rows[0].charged_micro_usd).toBe(rows[0].reserved_micro_usd);
      expect(rows[1].charged_micro_usd).toBe(2100);
      expect(rows[2].reason).toBe("provider_refusal");
      const ref = { requestId: rows[0].request_id, amount: 2100, providerReference: "fixture-report-2026-01" };
      expect((await dispatch(env, tenantB, root + "/reconcile", "POST", ref)).status).toBe(409);
      expect((await dispatch(env, token, root + "/reconcile", "POST", ref)).status).toBe(200);
      expect((await dispatch(env, token, root + "/reconcile", "POST", ref)).status).toBe(409);
      expect(sqlite.prepare("SELECT state, charged_micro_usd FROM ai_core_runs WHERE state='reconciled'").get())
        .toEqual({ state: "reconciled", charged_micro_usd: 2100 });
      expect(performance.now() - start).toBeGreaterThan(0);
    } finally { sqlite.close(); }
  });

  it("limits the pilot by flag, role and tenant settings", async () => {
    const db = testDatabase(); const { env, sqlite } = db;
    try {
      seed(db);
      const token = await createSession(env, "user-a");
      const settings = { enabled: true, dailyMicroUsd: 100000, routineModel: model, strategicModel: model };
      for (const [role, read, write] of [
        ["platform_admin", 200, 200], ["tenant_admin", 200, 403], ["operator", 200, 403], ["director", 403, 403], ["technician", 403, 403],
      ] as const) {
        sqlite.prepare("UPDATE users SET role=? WHERE id='user-a'").run(role);
        expect((await dispatch(env, token, root + "/settings")).status).toBe(read);
        expect((await dispatch(env, token, root + "/settings", "PUT", settings)).status).toBe(write);
      }
      sqlite.exec("UPDATE users SET role='platform_admin' WHERE id='user-a'");
      expect((await dispatch(env, token, root + "/settings", "PUT", { ...settings, strategicModel: "unknown-model" })).status).toBe(400);
      env.APP_ENV = "production";
      expect((await dispatch(env, token, root + "/settings")).status).toBe(404);
      env.APP_ENV = "staging"; env.AI_CORE_ENABLED = "false";
      expect((await dispatch(env, token, root + "/settings")).status).toBe(404);
    } finally { sqlite.close(); }
  });

  it("reserves atomic budget, preserves overruns, scopes by day and blocks replay", async () => {
    const db = testDatabase(); const { env, sqlite } = db;
    try {
      seed(db);
      const ledger = new D1Ledger(env.DB, "user-a");
      const reserve = (id: string, day = "2026-12-02") => ledger.reserve("a", day, id, 400, 1000, model, "briefing");
      const ids = Array.from({ length: 20 }, (_, i) => "run-" + i);
      const accepted = await Promise.all(ids.map(id => reserve(id)));
      expect(accepted.filter(Boolean)).toHaveLength(2);
      await ledger.settle("a", ids[0], 1600, { input: 2000, output: 200 }, "resp_overrun");
      expect(await reserve("extra")).toBe(false);
      expect(await reserve(ids[0], "2026-12-03")).toBe(false);
      expect(await reserve("new-day", "2026-12-03")).toBe(true);
    } finally { sqlite.close(); }
  });
});
