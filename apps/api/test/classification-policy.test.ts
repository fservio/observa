import { describe, expect, it } from "vitest";
import {
  applyClassificationPolicy,
  calculatePressure,
  normalizeCategory,
  normalizeComparable,
  CATEGORY_LABELS,
} from "../src/classification-policy";
import type { ComplaintClassification, PressureStats } from "../src/types";

const quietStats: PressureStats = {
  mentions1h: 1,
  mentions2h: 1,
  mentions6h: 1,
  uniqueAuthors1h: 1,
  uniqueAuthors2h: 1,
  uniqueAuthors6h: 1,
  sources6h: 1,
  baselineDailyAverage: 4,
};

const baseClassification: ComplaintClassification = {
  relevant: true,
  kind: "complaint",
  category: "interrupção no abastecimento",
  severity: "P4",
  confidence: 0.91,
  municipality: "Teresina",
  territory: "Entre Rios",
  sentiment: "negative",
  summary: "Morador relata falta de água.",
  evidence: ["sem abastecimento"],
  riskFlags: [],
  requiresHumanReview: false,
};

describe("classification policy", () => {
  it("preserves every canonical category label and code", () => {
    for (const [code, label] of Object.entries(CATEGORY_LABELS)) {
      expect(normalizeCategory(label)).toEqual({ code, label });
      expect(normalizeCategory(code)).toEqual({ code, label });
    }
  });
  it("normalizes accents and canonical service categories", () => {
    expect(normalizeComparable("Água Turva — Piauí")).toBe("agua turva piaui");
    expect(normalizeCategory("Interrupção no abastecimento")).toEqual({
      code: "water_outage",
      label: "Falta de água",
    });
  });

  it("detects complaint pressure from distinct authors", () => {
    expect(calculatePressure({ ...quietStats, uniqueAuthors2h: 3 }).level).toBe("watch");
    expect(calculatePressure({ ...quietStats, uniqueAuthors2h: 5 }).level).toBe("alert");
    expect(calculatePressure({ ...quietStats, uniqueAuthors1h: 10 }).level).toBe("crisis");
  });

  it("raises a low-severity complaint to P2 when concentration reaches alert", () => {
    const result = applyClassificationPolicy(baseClassification, {
      ...quietStats,
      mentions2h: 6,
      mentions6h: 10,
      uniqueAuthors2h: 6,
      uniqueAuthors6h: 8,
      sources6h: 2,
    });
    expect(result.severity).toBe("P2");
    expect(result.pressureLevel).toBe("alert");
    expect(result.requiresHumanReview).toBe(false);
  });

  it("reserves P1 for explicit critical risk", () => {
    expect(applyClassificationPolicy({ ...baseClassification, severity: "P1", riskFlags: [] }, quietStats).severity).toBe("P2");
    const result = applyClassificationPolicy({
      ...baseClassification,
      category: "Qualidade da água",
      severity: "P3",
      riskFlags: ["contamination"],
    }, quietStats);
    expect(result.severity).toBe("P1");
    expect(result.riskFlags).toContain("contamination");
  });
});
