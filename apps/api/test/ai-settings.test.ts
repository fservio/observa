import { describe, expect, it } from "vitest";
import { getAISettings, resolveAIEnv, saveAISettings, validateAISettings } from "../src/ai-settings";
import { testDatabase } from "./database";
import { requireRole } from "../src/auth";
import type { AuthUser } from "../src/types";

describe("OpenAI configuration", () => {
  it("encrypts, masks, preserves keys and isolates tenants", async () => {
    const { env, sqlite } = testDatabase();
    try {
      const saved = await saveAISettings(env, "a", "user-a", { model: "gpt-6.1-terra", enabled: true, apiKey: "test-secret" });
      expect(saved.configured).toBe(true);
      expect(JSON.stringify(saved)).not.toContain("test-secret");
      expect(JSON.stringify(sqlite.prepare("SELECT * FROM tenant_ai_settings").all())).not.toContain("test-secret");
      expect((await resolveAIEnv(env, "a")).OPENAI_API_KEY).toBe("test-secret");
      expect((await getAISettings(env, "b")).configured).toBe(false);
      await saveAISettings(env, "a", "user-a", { model: "gpt-6.1-terra", enabled: true, apiKey: "" });
      expect((await resolveAIEnv(env, "a")).OPENAI_API_KEY).toBe("test-secret");
      await saveAISettings(env, "a", "user-a", { model: "gpt-6.1-terra", enabled: false });
      await expect(resolveAIEnv(env, "a")).rejects.toThrow("desativada");
    } finally { sqlite.close(); }
  });
  it("rejects malformed settings and unauthorized roles", () => {
    expect(() => validateAISettings({ model: "https://untrusted.test", enabled: true })).toThrow();
    expect(() => validateAISettings({ model: "gpt-6.1-terra", enabled: "true" })).toThrow();
    expect(() => validateAISettings({ model: "gpt-6.1-terra", enabled: true, apiKey: "sk-proj-…" })).toThrow("chave informada");
    for (const role of ["director", "operator"] as const) {
      expect(() => requireRole({ role } as AuthUser, ["platform_admin", "tenant_admin", "technician"])).toThrow();
    }
  });
});
