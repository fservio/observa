import { coverage, type SourceHealth } from "../nexus/coverage";
import type { Env } from "../types";

const freshHours = 24;
interface Row { municipality_code: string; source_id: string; status: string; last_collected_at: string | null; blocked_until_ms: number | null; last_error: string | null }
export async function territorialCoverage(env: Env, tenant: string, cities: { code: string; signals: number }[], now = Date.now()) {
  const rows = await env.DB.prepare(`SELECT e.municipality_code,e.source_id,s.status,s.last_collected_at,s.last_error,
    p.blocked_until_ms FROM radar_expected_sources e
    JOIN sources s ON s.id=e.source_id AND s.tenant_id=e.tenant_id AND s.deleted_at IS NULL
    LEFT JOIN radar_source_policy p ON p.tenant_id=e.tenant_id AND p.source_id=e.source_id
    WHERE e.tenant_id=? AND e.municipality_code IN (SELECT value FROM json_each(?))
    ORDER BY e.municipality_code,e.source_id LIMIT 2001`)
    .bind(tenant, JSON.stringify(cities.map(city => city.code))).all<Row>();
  const truncated = rows.results.length > 2000;
  const byCity = new Map<string, Row[]>();
  for (const row of rows.results) {
    const group = byCity.get(row.municipality_code) ?? [];
    group.push(row);
    byCity.set(row.municipality_code,group);
  }
  return cities.map(city => {
    const records = truncated ? [] : byCity.get(city.code) ?? [];
    const health: SourceHealth[] = records.map(row => ({ id:row.source_id, lastSuccessfulAt: row.last_collected_at,
      state: row.status !== "active" || (row.blocked_until_ms ?? 0) > now ? "error" : row.last_collected_at && !row.last_error ? "ok" : "unknown" }));
    return { ...coverage({ municipalityCode: city.code, expectedSourceIds: records.map(r => r.source_id), signals: city.signals },
      health,new Date(now).toISOString(),freshHours), truncated };
  });
}
