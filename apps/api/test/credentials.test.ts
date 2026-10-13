import { describe, expect, it } from "vitest";
import { decryptCredentials, encryptCredentials } from "../src/credentials";
import type { Env } from "../src/types";

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

describe("integration credential vault", () => {
  it("encrypts and decrypts credentials with tenant/source isolation", async () => {
    const env = { CREDENTIALS_ENCRYPTION_KEY: randomKey() } as Env;
    const encrypted = await encryptCredentials(env, "tenant-a", "source-a", {
      accessToken: "secret-token",
      accountId: "1234",
    });

    expect(encrypted.ciphertext).not.toContain("secret-token");
    await expect(
      decryptCredentials(env, "tenant-a", "source-a", encrypted.ciphertext, encrypted.initializationVector),
    ).resolves.toEqual({ accessToken: "secret-token", accountId: "1234" });
    await expect(
      decryptCredentials(env, "tenant-b", "source-a", encrypted.ciphertext, encrypted.initializationVector),
    ).rejects.toThrow();
  });
});
