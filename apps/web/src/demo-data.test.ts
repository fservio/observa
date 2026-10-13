import { describe, expect, it } from "vitest";
import { demoDashboard, demoMentions } from "./demo-data";

describe("demonstration dataset", () => {
  it("keeps executive indicators and operational records coherent", () => {
    expect(demoDashboard.kpis.mentions).toBeGreaterThan(demoDashboard.kpis.relevantMentions);
    expect(demoDashboard.kpis.slaPercentage).toBeGreaterThanOrEqual(0);
    expect(demoDashboard.kpis.slaPercentage).toBeLessThanOrEqual(100);
    expect(demoMentions.some((mention) => mention.severity === "P1")).toBe(true);
    expect(demoMentions.every((mention) => mention.confidence != null && mention.confidence >= 0 && mention.confidence <= 1)).toBe(true);
    expect(demoDashboard.kpis.pressureAlerts).toBeGreaterThan(0);
    expect(demoDashboard.pressureClusters.some((cluster) => cluster.pressure_level === "crisis")).toBe(true);
  });
});
