import { describe, expect, it } from "vitest";
import { createSession } from "../src/auth";
import worker from "../src/index";
import { inspectMentions, SAMPLE_SQL } from "../src/nexus/adapter";
import { coverage, territorialAnomaly } from "../src/nexus/coverage";
import { canonicalUrl, correlate } from "../src/nexus/engine";
import { testDatabase } from "./database";

const words = "interrupção abastecimento região moradores fiscalização pressão baixa distribuição rede reservatório manutenção vistoria emergencial vazamento";
const roles = ["platform_admin", "tenant_admin", "technician", "operator", "director"];
const origin = "https://nexus.example.test";
const countRows = (sqlite: ReturnType<typeof testDatabase>["sqlite"], table: string) =>
  sqlite.prepare("SELECT COUNT(*) AS n FROM " + table).get()?.n;

describe("Nexus staging", () => {
  it("excludes archive section labels from thematic correlation while preserving canonical duplicates", () => {
    const base = { tenantId: "a", title: "Angical - PI", text: words, publishedAt: "2026-12-04T12:00:00Z",
      municipalityCode: "2200608", categoryCode: "water_test", sourceId: "site" };
    const signals = [
      { ...base, id: "sport", url: "https://example.test/angical-tera-rodada-dupla-pelo-campeonato-municipal" },
      { ...base, id: "business", url: "https://example.test/angical-promove-consultoria-gratuita-para-empresarios" },
      { ...base, id: "duplicate", url: "https://example.test/angical-tera-rodada-dupla-pelo-campeonato-municipal" },
      { ...base, id: "water01", title: "Moradores relatam abastecimento irregular no centro",
        url: "https://example.test/moradores-relatam-abastecimento-irregular-no-centro" },
      { ...base, id: "water02", title: "Moradores relatam abastecimento irregular no centro",
        url: "https://example.test/abastecimento-irregular-moradores-reclamam-do-fornecimento" },
    ];
    const result = correlate("a", signals);
    expect(result.weakPublicationTitles).toBe(3);
    expect(result.complete).toBe(false);
    expect(result.edges.map(edge => [edge.from, edge.to, edge.kind])).toEqual([
      ["duplicate", "sport", "same_document"],
      ["water01", "water02", "possible_republication"],
    ]);
  });

  it("enforces Shield, the session tenant, role and object ownership, and preserves case links", async () => {
    const { env, sqlite } = testDatabase();
    try {
      const sql = sqlite.prepare(`INSERT INTO mentions (id, tenant_id, content, content_hash, channel, classification_status, published_at,
        municipality_code, category_code, source_id) VALUES (?, ?, ?, ?, 'rss', 'completed', ?, '2211001', 'water_test', ?)`);
      const when = new Date(Date.now() - 60000).toISOString();
      sqlite.exec(`INSERT INTO sources (id, tenant_id, type, name, status, last_collected_at)
        VALUES ('own-source', 'a', 'rss', 'Fonte A', 'active', CURRENT_TIMESTAMP), ('foreign-source', 'b', 'rss', 'Fonte B', 'active', CURRENT_TIMESTAMP);
        INSERT INTO cases (id, tenant_id, title, category, severity) VALUES ('own-case', 'a', 'Caso próprio', 'Outros', 'P4'),
          ('foreign-case', 'b', 'Caso externo', 'Outros', 'P4');`);
      sql.run("a1", "a", words, "a1", when, "own-source");
      sql.run("a2", "a", words, "a2", when, "foreign-source");
      sql.run("b1", "b", words, "b1", when, "foreign-source");
      sqlite.exec("INSERT INTO case_mentions (case_id, mention_id) VALUES ('own-case','a1'), ('foreign-case','a2')");
      const token = await createSession(env, "user-a");
      env.APP_ENV = "staging";
      env.WEB_ORIGIN = origin;
      env.SHIELD_CLOUDFLARE_INGRESS = "true";
      env.SHIELD_RATE_SECRET = "synthetic-nexus-test-secret-longer-than-32";
      const body = { days: 2, expectedUser: "user-a", expectedTenant: "a" };
      function send(path: string, payload?: unknown, headerOrigin = origin) {
        return worker.fetch(new Request(origin + path, {
          method: payload === undefined ? "GET" : "POST",
          headers: { Origin: headerOrigin, "Content-Type": "application/json", Cookie: "observa_session=" + token, "CF-Connecting-IP": "192.0.2.10" },
          body: payload === undefined ? undefined : JSON.stringify(payload),
        }), env);
      }
      const analysis = "/api/nexus/analysis";
      expect((await send(analysis, body)).status).toBe(404);
      env.NEXUS_ENABLED = "true";
      for (const role of roles) {
        sqlite.prepare("UPDATE users SET role = ? WHERE id = 'user-a'").run(role);
        const authorized = role === "platform_admin" || role === "tenant_admin";
        const me = await (await send("/api/auth/me")).json() as { user: { nexusAvailable: boolean } };
        expect(me.user.nexusAvailable).toBe(authorized);
        const response = await send(analysis, body);
        expect(response.status).toBe(authorized ? 200 : 403);
        if (authorized) {
          const result = await response.json() as Awaited<ReturnType<typeof inspectMentions>>;
          expect(result.edges).toHaveLength(1);
          expect(result.mentions).toEqual([
            expect.objectContaining({ id: "a1", source: "Fonte A", caseId: "own-case", sourceHealth: expect.objectContaining({ state: "active" }) }),
            expect.objectContaining({ id: "a2", source: null, caseId: null }),
          ]);
          expect(response.headers.get("cache-control")).toBe("no-store");
        }
      }
      expect((await send("/api/cases/foreign-case")).status).toBe(404);
      expect((await send("/api/nexus/mentions/b1")).status).toBe(404);
      expect((await send(analysis, body, "https://outside.example.test")).status).toBe(403);
      sqlite.exec("UPDATE users SET role = 'tenant_admin' WHERE id = 'user-a'");
      expect((await send(analysis, { ...body, expectedTenant: "b" })).status).toBe(403);
      expect((await send(analysis, { ...body, tenantId: "b" })).status).toBe(400);
      expect((await send(analysis, { ...body, days: 30 })).status).toBe(400);
      const historical = new Date(Date.now() - 50 * 86_400_000).toISOString();
      const updatePeriod = sqlite.prepare("UPDATE mentions SET published_at = ?, captured_at = ? WHERE id IN ('a1', 'a2', 'b1')");
      updatePeriod.run(historical, historical);
      const historicResponse = await send(analysis, { ...body, days: 90 });
      expect(historicResponse.status).toBe(200);
      const historicResult = await historicResponse.json() as Awaited<ReturnType<typeof inspectMentions>>;
      expect(historicResult.mentions.map(mention => mention.id)).toEqual(["a1", "a2"]);
      env.APP_ENV = "production";
      expect((await send(analysis, body)).status).toBe(404);
      expect(countRows(sqlite, "case_mentions")).toBe(2);
      expect(countRows(sqlite, "cases")).toBe(2);
    } finally { sqlite.close(); }
  });

  it("caps concurrent on-demand analysis and reports truncation with an indexed candidate scan", async () => {
    const { env, sqlite } = testDatabase();
    try {
      const end = new Date();
      const start = new Date(end.getTime() - 3600000);
      const publication = new Date(end.getTime() - 1000).toISOString();
      sqlite.exec("UPDATE users SET role = 'tenant_admin' WHERE id = 'user-a'");
      sqlite.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<805)
        INSERT INTO mentions (id, tenant_id, content, content_hash, channel, classification_status, published_at, municipality_code, category_code)
        SELECT 'm'||x, 'a', ?, 'm'||x, 'rss', 'completed', ?, '2211001', 'water_test' FROM n`).run(words, publication);
      sqlite.prepare("UPDATE mentions SET content = content || substr(quote(zeroblob(9000)),1,9000) WHERE id = 'm800'").run();
      const result = await inspectMentions(env.DB, "a", start.toISOString(), end.toISOString());
      expect(result).toMatchObject({ processed: 120, scanTruncated: true, sampleTruncated: true, complete: false });
      expect(result.edges).toHaveLength(200);
      expect(result.omittedEdges).toBeGreaterThan(6000);
      const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + SAMPLE_SQL).all("a", start.toISOString().slice(0, 10), start.toISOString(), end.toISOString(), "a");
      expect(JSON.stringify(plan)).toContain("idx_mentions_tenant_captured");
      const token = await createSession(env, "user-a");
      Object.assign(env, { APP_ENV: "staging", WEB_ORIGIN: origin, NEXUS_ENABLED: "true", SHIELD_CLOUDFLARE_INGRESS: "true",
        SHIELD_RATE_SECRET: "synthetic-nexus-test-secret-longer-than-32" });
      const request = () => new Request(origin + "/api/nexus/analysis", {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json", Cookie: "observa_session=" + token, "CF-Connecting-IP": "192.0.2.10" },
        body: JSON.stringify({ days: 1, expectedUser: "user-a", expectedTenant: "a" }),
      });
      const statuses = (await Promise.all(Array.from({ length: 8 }, () => worker.fetch(request(), env)))).map(r => r.status).sort();
      expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429, 429]);
    } finally { sqlite.close(); }
  });
});

it("respects Fortaleza midnight, skips missing or incomparable days and distinguishes source health", () => {
  const history = Array.from({ length: 14 }, (_, index) => ({
    date: "2026-11-" + String(index + 1).padStart(2, "0"), count: 2, complete: true, coverageRevision: "territory-a-v1",
  }));
  const current = { date: "2026-11-15", count: 12, complete: true, coverageRevision: "territory-a-v1" };
  expect(territorialAnomaly([...history, current], "2026-11-16T02:59:59Z").date).toBe("2026-11-14");
  expect(territorialAnomaly([...history, current], "2026-11-16T03:00:00Z")).toMatchObject({ status: "above_baseline", sample: 14 });
  expect(territorialAnomaly([...history, { ...current, complete: false }], "2026-11-16T03:00:00Z").status).toBe("insufficient_data");
  expect(territorialAnomaly([...history, { ...current, coverageRevision: "changed" }], "2026-11-16T03:00:00Z").status).toBe("insufficient_data");
  const input = { municipalityCode: "2211001", expectedSourceIds: ["a"], signals: 0 };
  const now = "2026-11-16T03:00:00Z";
  expect(coverage(input, [], now).status).toBe("unknown");
  expect(coverage(input, [{ id: "a", state: "error", lastSuccessfulAt: null }], now).status).toBe("blind_spot");
  expect(canonicalUrl("https://example.com/?page=1&sort=2")).not.toBe(canonicalUrl("https://example.com/?sort=2&page=1"));
});

it("preserves result order while omitting unrelated comparisons", () => {
  const inputs = Array.from({length:120}, (_, index) => ({
    id: String(index).padStart(3,"0"), tenantId:"a", title:words, text:words,
    publishedAt:new Date(Date.UTC(2026,10,16,12,index)).toISOString(),
    municipalityCode:String(2200000+index), categoryCode:"water_test", sourceId:null,
    url:index<3?"https://example.test/article":null,
  }));
  const result=correlate("a",inputs,{maxSignals:120,maxEdges:2});
  expect(result.comparedPairs).toBe(3);
  expect(result.omittedEdges).toBe(1);
  expect(result.edges.map(edge=>[edge.from,edge.to,edge.kind])).toEqual([
    ["000","001","same_document"],["000","002","same_document"],
  ]);
});
