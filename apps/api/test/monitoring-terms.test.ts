import { describe, expect, it } from "vitest";
import { matchMonitoringTerms } from "../src/collectors/common";
import type { MonitoringTerm } from "../src/types";

function term(
  value: string,
  action: MonitoringTerm["action"] = "include",
  channels = ["all"],
): MonitoringTerm {
  return {
    id: crypto.randomUUID(),
    term: value,
    action,
    match_type: "contains",
    channels_json: JSON.stringify(channels),
    municipality: null,
    territory: null,
    priority: "normal",
    status: "active",
  };
}

describe("monitoring terms", () => {
  it("matches accents and applies exclusions before inclusion", () => {
    const terms = [term("Observa"), term("vaga de emprego", "exclude")];
    expect(matchMonitoringTerms("Reclamação sobre OBSERVA", "google", terms)).toEqual(["Observa"]);
    expect(matchMonitoringTerms("Observa abriu vaga de emprego", "google", terms)).toBeNull();
  });

  it("respects channel-specific rules", () => {
    const terms = [term("sem água", "include", ["instagram"])];
    expect(matchMonitoringTerms("Estamos sem água", "instagram", terms)).toEqual(["sem água"]);
    expect(matchMonitoringTerms("Estamos sem água", "rss", terms)).toEqual([]);
  });
});
