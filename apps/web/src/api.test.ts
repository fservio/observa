import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe("AI client", () => {
  it("never saves keys or pretends to generate responses in demo mode", async () => {
    vi.stubEnv("VITE_DEMO_MODE", "true");
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("./api");
    await expect(api.saveAISettings({ model: "test", enabled: true, apiKey: "not-a-real-key" })).rejects.toThrow("demonstrativo");
    await expect(api.draftMention("mention", "release")).rejects.toThrow("demonstrativo");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("sends only the mention reference and selected format to the application backend", async () => {
    vi.stubEnv("VITE_DEMO_MODE", "false");
    const fetchMock = vi.fn(async () => Response.json({ response: "Texto", draftId: "draft" }));
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("./api");
    await api.draftMention("mention", "press_note");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/ai/draft"), expect.objectContaining({
      credentials: "include", body: JSON.stringify({ mentionId: "mention", format: "press_note" }),
    }));
  });
});

it("keeps one fixed demonstration period even if a different one is requested", async () => {
  vi.stubEnv("VITE_DEMO_MODE", "true");
  const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  const { api } = await import("./api");
  expect(await api.dashboard(7, { channel: "web" })).toEqual(await api.dashboard(365));
  expect(fetchMock).not.toHaveBeenCalled();
});
