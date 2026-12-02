import { describe, expect, it } from "vitest";
import { COMMANDS, initials, searchCommands, visibleCommands } from "./commands";
import { canAccessPage } from "../navigation";

describe("application shell command registry", () => {
  it("covers all ten existing pages exactly once", () => {
    expect(COMMANDS).toHaveLength(10);
    expect(new Set(COMMANDS.map(c => c.id)).size).toBe(10);
  });
  it("matches accents, case and multiple words", () => {
    expect(searchCommands(COMMANDS, "  CONFIGURACOES IA ").map(c => c.id)).toEqual(["settings"]);
  });
  it("finds aliases", () => {
    expect(searchCommands(COMMANDS, "abastecimento").map(c => c.id)).toEqual(["incidents"]);
  });
  it("returns no results for an unknown command", () => {
    expect(searchCommands(COMMANDS, "xyznotfound")).toEqual([]);
  });
  it("returns all permitted commands for blank search", () => {
    expect(searchCommands(COMMANDS, "   ")).toEqual(COMMANDS);
  });
  it.each(["director", "operator"] as const)("never reveals settings for %s", role => {
    const allowed = visibleCommands(page => canAccessPage(page, role));
    expect(searchCommands(allowed, "configuracoes")).toEqual([]);
    expect(allowed).toHaveLength(9);
  });
  it.each(["platform_admin", "tenant_admin", "technician"] as const)("preserves settings for %s", role => {
    expect(visibleCommands(page => canAccessPage(page, role))).toHaveLength(10);
  });
  it("preserves the existing demo navigation policy", () => {
    expect(visibleCommands(page => canAccessPage(page, "operator", true))).toHaveLength(10);
  });
  it("handles whitespace and blank names", () => {
    expect(initials("  Ana   Silva  ")).toBe("AS");
    expect(initials("")).toBe("?");
  });
});
