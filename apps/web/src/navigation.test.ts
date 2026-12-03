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

it("hides Nexus without the server capability and resolves case deep links", () => {
  expect(pageFromHash("#/casos?case=example")).toBe("cases");
  expect(resolvePage("nexus", "tenant_admin")).toBe("dashboard");
  expect(resolvePage("nexus", "director", false, true)).toBe("dashboard");
  expect(resolvePage("nexus", "tenant_admin", true, true)).toBe("dashboard");
  expect(resolvePage("nexus", "tenant_admin", false, true)).toBe("nexus");
});

it("resolves Atlas deep links only with the server capability outside demo mode", () => {
  expect(pageFromHash("#/atlas?code=2211001&days=7")).toBe("atlas");
  expect(resolvePage("atlas", "director")).toBe("dashboard");
  expect(resolvePage("atlas", "director", true, false, false, false, true)).toBe("dashboard");
  expect(resolvePage("atlas", "director", false, false, false, false, true)).toBe("atlas");
});

it("resolves Copilot only for an available authenticated workspace", () => {
  expect(pageFromHash("#/copilot")).toBe("copilot");
  expect(resolvePage("copilot","tenant_admin")).toBe("dashboard");
  expect(resolvePage("copilot","tenant_admin",false,false,false,false,false,true)).toBe("copilot");
  expect(resolvePage("copilot","tenant_admin",true,false,false,false,false,true)).toBe("dashboard");
});

it("exposes Content Studio only in the authenticated feature scope", () => {
  expect(pageFromHash("#/editor")).toBe("editor");
  expect(resolvePage("editor","director")).toBe("dashboard");
  expect(resolvePage("editor","director",false,false,false,false,false,false,true)).toBe("editor");
  expect(resolvePage("editor","director",true,false,false,false,false,false,true)).toBe("dashboard");
});
