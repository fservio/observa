import { expect, it } from "vitest";
import { createSession } from "../src/auth";
import worker from "../src/index";
import { connectingIp } from "../src/shield/worker";
import { testDatabase } from "./database";

it("scopes reads and mutations to the active tenant across all five roles", async () => {
  const { env, sqlite } = testDatabase();
  env.WEB_ORIGIN = "https://app.example.test";
  env.SENTINEL_ENABLED = "true";
  try {
    sqlite.exec(`INSERT INTO cases (id, tenant_id, title, category, severity) VALUES
      ('own-case', 'a', 'Caso próprio', 'Outros', 'P4'), ('foreign-case', 'b', 'Caso de outra organização', 'Outros', 'P4');
      INSERT INTO mentions (id, tenant_id, content, content_hash, channel) VALUES
      ('own-mention', 'a', 'Relato próprio', 'a-hash', 'instagram'),
      ('foreign-mention', 'b', 'Relato de outra organização', 'b-hash', 'instagram');`);
    const token = await createSession(env, "user-a");
    const send = (path: string, method = "GET") => worker.fetch(new Request(env.WEB_ORIGIN + path, {
      method,
      headers: { Origin: env.WEB_ORIGIN, Cookie: "observa_session=" + token },
    }), env);
    for (const role of ["platform_admin", "tenant_admin", "technician", "director", "operator"]) {
      sqlite.prepare("UPDATE users SET role = ? WHERE id = 'user-a'").run(role);
      expect((await send("/api/cases/foreign-case")).status).toBe(404);
      expect((await send("/api/incidents/foreign-incident")).status).toBe(404);
      expect(await (await send("/api/mentions/foreign-mention/draft")).json()).toEqual({ draft: null });
      expect(await (await send("/api/operations/jobs/foreign-job/history")).json()).toEqual({ items: [] });
      expect((await send("/api/sentinel/inbox?expectedTenant=b")).status).toBe(403);
      expect((await send("/api/dashboard?expectedTenant=b")).status).toBe(403);
      expect((await send("/api/sources/foreign-source", "DELETE")).status).toBe(
        ["platform_admin", "tenant_admin", "technician"].includes(role) ? 404 : 403,
      );
      expect((await send("/api/cases/own-case")).status).toBe(200);
      expect(await (await send("/api/mentions?tenantId=b")).text()).not.toContain("foreign-mention");
    }
    sqlite.exec("UPDATE sessions SET expires_at = '2000-01-01'");
    expect((await send("/api/auth/me")).status).toBe(401);
    const invalid = new Request(env.WEB_ORIGIN + "/api/auth/me", { headers: { Cookie: "observa_session=%" } });
    expect((await worker.fetch(invalid, env)).status).toBe(401);
  } finally { sqlite.close(); }
});

it("rejects missing origin and untrusted identity and fails closed if D1 is unavailable", async () => {
  const { env, sqlite } = testDatabase();
  try {
    env.WEB_ORIGIN = "https://app.example.test";
    env.SHIELD_RATE_SECRET = "test-only-secret-of-more-than-32-characters";
    env.SHIELD_CLOUDFLARE_INGRESS = "true";
    const login = (headers: Record<string, string>) => worker.fetch(new Request(env.WEB_ORIGIN + "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}",
    }), env);
    expect((await login({})).status).toBe(403);
    expect((await login({ Origin: env.WEB_ORIGIN, "X-Forwarded-For": "192.0.2.10" })).status).toBe(503);
    const ipRequest = new Request(env.WEB_ORIGIN, { headers: { "CF-Connecting-IP": "2001:0db8:0:0:0:0:0:1" } });
    expect(connectingIp(ipRequest, env)).toBe("2001:db8::1");
    sqlite.close();
    expect((await login({ Origin: env.WEB_ORIGIN, "CF-Connecting-IP": "2001:db8::1" })).status).toBe(503);
  } finally { if (sqlite.isOpen) sqlite.close(); }
});
