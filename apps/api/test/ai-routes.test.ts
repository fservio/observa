import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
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
