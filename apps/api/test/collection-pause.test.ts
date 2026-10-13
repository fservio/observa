import { describe, expect, it, vi } from "vitest";
import { createCollectionRun, dispatchJobs, executeJob } from "../src/jobs";
import type { Env } from "../src/types";

describe("installation collection switch", () => {
  it.each([undefined, "false"])("blocks collection before database or provider access when %s", async (flag) => {
    const prepare = vi.fn();
    const env = { COLLECTION_ENABLED: flag, DB: { prepare } } as unknown as Env;
    await expect(createCollectionRun(env, "tenant", "user", "manual")).rejects.toThrow("desativadas");
    await expect(dispatchJobs(env, "tenant")).resolves.toEqual({ sent: 0, deferred: 0 });
    await expect(executeJob(env, { kind: "collect_source", tenantId: "tenant", runId: "run", sourceId: "source", triggerType: "scheduled" })).rejects.toThrow("desativadas");
    expect(prepare).not.toHaveBeenCalled();
  });
});
