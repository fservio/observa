import { expect, it } from "vitest";
import { createSession } from "../src/auth";
import worker from "../src/index";
import { testDatabase } from "./database";

it("keeps retained links, historical actor labels and export context inside the authenticated tenant", async () => {
  const { env, sqlite } = testDatabase();
  env.WEB_ORIGIN = "https://qa.example.test";
  try {
    sqlite.exec(`
      INSERT INTO users (id,tenant_id,name,email,password_hash,role)
        VALUES ('user-b','b','Nome sintético B','b@example.test','fixture','tenant_admin');
      INSERT INTO sources (id,tenant_id,type,name) VALUES ('source-b','b','rss','Fonte sintética B');
      INSERT INTO cases (id,tenant_id,title,category,severity) VALUES
        ('case-a','a','Caso sintético A','Outros','P2'), ('case-b','b','Caso sintético B','Outros','P2');
      INSERT INTO mentions(id,tenant_id,content,content_hash,channel,source_id)
        VALUES ('mention-a','a','Registro sintético A','m-a','rss','source-b');
      INSERT INTO case_mentions(case_id,mention_id) VALUES ('case-a','mention-a'), ('case-b','mention-a');
      INSERT INTO case_events (id,tenant_id,case_id,actor_id,event_type,note,before_json,after_json)
        VALUES ('case-event-a','a','case-a','user-b','status_changed','Evento histórico','{}','{}');
    `);
    const token = await createSession(env, "user-a");
    const get = (path: string, context?: string) => worker.fetch(new Request(env.WEB_ORIGIN + path, {
      headers: { Cookie: "observa_session=" + token, ...(context ? { "X-Observa-Context": context } : {}) },
    }), env);
    const stale = encodeURIComponent(JSON.stringify(["b", "user-b"]));
    const own = encodeURIComponent(JSON.stringify(["a", "user-a"]));
    for (const role of ["platform_admin", "tenant_admin", "director", "technician", "operator"]) {
      sqlite.prepare("UPDATE users SET role=? WHERE id='user-a'").run(role);
      expect((await get("/api/reports?kind=critical", stale)).status).toBe(403);
      expect(await (await get("/api/reports?kind=critical", own)).text()).not.toContain("Caso sintético B");
      const feed = await (await get("/api/mentions", own)).json() as { items: unknown[] };
      expect(feed.items).toHaveLength(1);
      expect(feed.items[0]).toMatchObject({ id: "mention-a", case_id: "case-a", source_name: null });
      const detail = await (await get("/api/cases/case-a", own)).json() as { events: Array<{ actor_name: string }> };
      expect(detail.events.map(event => event.actor_name)).toEqual(["Usuário indisponível"]);
    }
    expect((await worker.fetch(new Request(env.WEB_ORIGIN + "/missing-asset"), env)).status).toBe(404);
  } finally { sqlite.close(); }
});
