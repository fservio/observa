import { describe, expect, it } from "vitest";
import { getSeverity, getEvidenceStatus, severityLabels, evidenceLabels } from "./semantics";

describe("semantic labels", () => {
  it.each(Object.entries(severityLabels))("severity %s", (key, label) => {
    expect(getSeverity(key)).toEqual(label);
  });
  it.each(Object.entries(evidenceLabels))("evidence %s", (key, label) => {
    expect(getEvidenceStatus(key)).toEqual(label);
  });
  it.each([undefined, null, "", "P0", "constructor", "__proto__", 1, {}])("unknown value %s is not verified or low severity", (value) => {
    expect(getSeverity(value)).toEqual(severityLabels.pending);
    expect(getEvidenceStatus(value)).toEqual(evidenceLabels.unavailable);
  });
});
