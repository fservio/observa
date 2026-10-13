import { describe, expect, it } from "vitest";
import { testDatabase } from "./database";
import { pressureStats } from "../src/classification-service";
import { getDashboardSummary } from "../src/data";
import { resolveMunicipality } from "../src/geography";

describe("analytics SQL", () => {
  it("resolves official municipality names containing punctuation and aliases", async () => {
    const { env, sqlite } = testDatabase();
    try {
      expect((await resolveMunicipality(env, "Barra D'Alcântara - PI"))?.name).toContain("Alcântara");
      expect((await resolveMunicipality(env, "THE"))?.name).toBe("Teresina");
      expect(await resolveMunicipality(env, "Local não informado")).toBeNull();
    } finally { sqlite.close(); }
  });
  it("uses publication time, counts only complaints and identified handles", async () => {
    const { env, sqlite } = testDatabase();
    try {
      const insert = sqlite.prepare(`INSERT INTO mentions (id, tenant_id, content, content_hash, channel, category_code, municipality_key, relevance_score, classification_kind, author_handle, published_at)
        VALUES (?, ?, 'Relato', ?, ?, 'water_outage', 'ibge:2211001', .9, ?, ?, ?)`);
      const now = new Date(Date.now() - 60_000).toISOString();
      insert.run("one", "a", "one", "instagram", "complaint", "morador", now);
      insert.run("two", "a", "two", "instagram", "complaint", "morador", now);
      insert.run("anon", "a", "anon", "instagram", "complaint", null, now);
      insert.run("news", "a", "news", "news", "news", "portal", now);
      insert.run("old", "a", "old", "instagram", "complaint", "antigo", "2020-01-01T10:00:00Z");
      insert.run("unknown-date", "a", "unknown-date", "instagram", "complaint", "semdata", null);
      insert.run("future", "a", "future", "instagram", "complaint", "futuro", "2099-01-01T00:00:00Z");
      insert.run("other-tenant", "b", "other-tenant", "instagram", "complaint", "outro", now);
      const stats = await pressureStats(env, "a", "water_outage", "ibge:2211001");
      expect(stats.mentions6h).toBe(3);
      expect(stats.uniqueAuthors6h).toBe(1);
      const dashboard = await getDashboardSummary(env, "a", "7");
      expect(dashboard.kpis.mentions).toBe(7);
      expect(dashboard.kpis.relevantMentions).toBe(6);
      expect(dashboard.kpis.averageResponseMinutes).toBeNull();
      expect(dashboard.kpis.slaPercentage).toBeNull();
    } finally { sqlite.close(); }
  });
  it("expires stored alerts and uses consistent date formats at the period boundary", async () => {
    const { env, sqlite } = testDatabase();
    try {
      const boundary = new Date(Date.now() - 7 * 86400000 + 60_000).toISOString().replace('T', ' ').slice(0, 19);
      sqlite.prepare(`INSERT INTO mentions (id, tenant_id, content, content_hash, channel, captured_at) VALUES ('edge', 'a', 'Relato', 'edge', 'instagram', ?)`).run(boundary);
      sqlite.exec(`INSERT INTO cases (id, tenant_id, title, category, category_code, municipality_key, severity, pressure_level, pressure_score)
        VALUES ('case', 'a', 'Caso', 'Falta de água', 'water_outage', 'ibge:2211001', 'P2', 'crisis', 100);`);
      const dashboard = await getDashboardSummary(env, "a", "7");
      expect(dashboard.kpis.mentions).toBe(1);
      expect(dashboard.kpis.pressureAlerts).toBe(0);
      expect(dashboard.pressureClusters[0].pressure_level).toBe("normal");
    } finally { sqlite.close(); }
  });
});
