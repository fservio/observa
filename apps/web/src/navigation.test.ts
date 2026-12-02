import { describe, expect, it } from "vitest";
import { canAccessPage, pageFromHash, pageHash, resolvePage } from "./navigation";
import type { PageId, User } from "./types";

const pages: PageId[] = ["dashboard", "monitoring", "cases", "incidents", "operations", "sources", "terms", "knowledge", "reports", "settings"];

describe("navigation", () => {
  it.each(pages)("round-trips %s", (page) => {
    expect(pageFromHash(pageHash(page))).toBe(page);
  });
  it.each(["", "#", "#/unknown", "#/__proto__", "#/%ZZ"])("falls back for %s", (hash) => {
    expect(pageFromHash(hash)).toBe("dashboard");
  });
  it("accepts a trailing slash", () => {
    expect(pageFromHash("#/casos/")).toBe("cases");
  });
  it.each(["platform_admin", "tenant_admin", "technician"] as User["role"][])("allows settings for %s", (role) => {
    expect(resolvePage("settings", role)).toBe("settings");
  });
  it.each(["director", "operator"] as User["role"][])("blocks direct settings routes for %s", (role) => {
    expect(canAccessPage("settings", role)).toBe(false);
    expect(resolvePage("settings", role)).toBe("dashboard");
    expect(resolvePage("cases", role)).toBe("cases");
  });
  it("preserves existing demo-mode behavior", () => {
    expect(resolvePage("settings", "operator", true)).toBe("settings");
  });
});
