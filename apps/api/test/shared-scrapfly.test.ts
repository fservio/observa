import { expect, it } from "vitest";
import worker from "../src/index";
import { createSession } from "../src/auth";
import { encryptCredentials, loadInstagramScrapflyCredentials, loadSourceCredentials } from "../src/credentials";
import { testDatabase } from "./database";

it("shares an existing Instagram key only within its organization, without enabling collection", async () => {
  const { env, sqlite } = testDatabase();
  try {
    env.COLLECTION_ENABLED = "false";
    env.WEB_ORIGIN = "http://localhost";
    sqlite.exec(`UPDATE users SET role='tenant_admin' WHERE id='user-a';
      INSERT INTO sources(id,tenant_id,type,provider,name,status) VALUES
      ('first','a','instagram','scrapfly','Perfil inicial','paused'),
      ('second','a','instagram','scrapfly','Segundo perfil','paused'),
      ('new','a','instagram','scrapfly','Perfil novo','pending_credentials'),
      ('search','a','website','scrapfly','Busca','paused'),
      ('other','b','instagram','scrapfly','Outra empresa','paused');`);
    for (const [id, tenant, key] of [["first", "a", "fixture-instagram"], ["search", "a", "fixture-search"], ["other", "b", "fixture-other"]]) {
      const encrypted = await encryptCredentials(env, tenant, id, { apiKey: key });
      sqlite.prepare(`INSERT INTO integration_credentials(id,tenant_id,source_id,provider,label,ciphertext,initialization_vector,created_by)
        VALUES(?,?,?,'scrapfly',?,?,?,'user-a')`).run(id,tenant,id,id,encrypted.ciphertext,encrypted.initializationVector);
    }
    const token = await createSession(env, "user-a");
    const call = (input?: object) => worker.fetch(new Request("http://localhost/api/integrations/scrapfly/instagram", {
      method: input ? "PUT" : "GET",
      headers: { Origin: "http://localhost", "Content-Type": "application/json", Cookie: "observa_session=" + token },
      body: input ? JSON.stringify(input) : undefined,
    }), env);
    expect(await loadInstagramScrapflyCredentials(env, "a", "second")).toEqual({});
    expect(await (await call()).json()).toEqual({ configured: false, candidates: [{ id: "first", name: "Perfil inicial" }] });
    expect((await call({ sourceId: "other" })).status).toBe(404);
    expect((await call({ sourceId: "search" })).status).toBe(404);
    expect((await call({ sourceId: "first", apiKey: "fixture" })).status).toBe(400);
    const response = await call({ sourceId: "first" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ configured: true, candidates: [{ id: "first", name: "Perfil inicial" }] });
    expect(await loadInstagramScrapflyCredentials(env, "a", "second")).toEqual({ apiKey: "fixture-instagram" });
    expect(await loadInstagramScrapflyCredentials(env, "b", "other")).toEqual({ apiKey: "fixture-other" });
    expect(await loadSourceCredentials(env, "a", "search")).toEqual({ apiKey: "fixture-search" });
    expect(sqlite.prepare("SELECT count(*) AS n FROM sources WHERE status='active'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM work_jobs").get()).toEqual({ n: 0 });
    expect((await call({ apiKey: "fixture-rotated" })).status).toBe(200);
    expect(await loadInstagramScrapflyCredentials(env, "a", "second")).toEqual({ apiKey: "fixture-rotated" });
    sqlite.exec("UPDATE users SET role='technician' WHERE id='user-a'");
    expect((await call({ sourceId: "first" })).status).toBe(403);
  } finally { sqlite.close(); }
});
