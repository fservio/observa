import { afterEach, describe, expect, it, vi } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth";
afterEach(() => vi.restoreAllMocks());

describe("password hashing", () => {
  it('verifies existing hashes unchanged when the production native iteration cap is imposed', async () => {
    const encoded = await hashPassword('senha-fixture-compatibilidade');
    vi.spyOn(crypto.subtle, 'deriveBits').mockRejectedValue(new DOMException('Native iteration cap', 'NotSupportedError'));
    expect(await verifyPassword('senha-fixture-compatibilidade', encoded)).toBe(true);
    expect(await verifyPassword('senha-incorreta', encoded)).toBe(false);
    const fallback = await hashPassword('senha-fixture-compatibilidade');
    vi.restoreAllMocks();
    expect(await verifyPassword('senha-fixture-compatibilidade', fallback)).toBe(true);
  });
  it("accepts the correct password and rejects a different one", async () => {
    const encoded = await hashPassword("uma-senha-segura-123");
    expect(encoded.split('$')[1]).toBe('210000');
    expect(await verifyPassword("uma-senha-segura-123", encoded)).toBe(true);
    expect(await verifyPassword("senha-incorreta", encoded)).toBe(false);
  });
});
