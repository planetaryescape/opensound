import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { describe, expect, it } from "vitest";
import { AppleAuthError, developerToken } from "./auth";
import type { AppleCredentials } from "./auth";

const credentials: AppleCredentials = {
  teamId: "TEAM123456",
  keyId: "KEY1234567",
  privateKey: Redacted.make("invalid-private-key-canary"),
};

const fixedClock = (millis: number): Clock.Clock => ({
  currentTimeMillisUnsafe: () => millis,
  currentTimeMillis: Effect.succeed(millis),
  currentTimeNanosUnsafe: () => BigInt(millis) * 1_000_000n,
  currentTimeNanos: Effect.succeed(BigInt(millis) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => 0n,
  monotonicTimeNanos: Effect.succeed(0n),
  sleep: () => Effect.void,
});

const generatedCredentials = async (namedCurve = "P-256") => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve }, true, [
    "sign",
    "verify",
  ]);
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const body = btoa(String.fromCharCode(...new Uint8Array(pkcs8)));
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
  return {
    credentials: { ...credentials, privateKey: Redacted.make(pem) },
    publicKey: pair.publicKey,
  };
};

describe("developerToken", () => {
  it("signs a redacted ES256 JWT with a five-minute lifetime using the Effect clock", async () => {
    const generated = await generatedCredentials();
    const program = developerToken(generated.credentials);

    for (const millis of [1_800_000_000_987, 1_800_000_600_123]) {
      const token = await Effect.runPromise(
        program.pipe(Effect.provideService(Clock.Clock, fixedClock(millis))),
      );
      expect(Redacted.isRedacted(token)).toBe(true);
      expect(String(token)).not.toContain(Redacted.value(token));
      expect(JSON.stringify(token)).not.toContain(Redacted.value(token));

      const parts = Redacted.value(token).split(".");
      expect(parts).toHaveLength(3);
      const [header, claims, signature] = parts;
      if (header === undefined || claims === undefined || signature === undefined) {
        throw new Error("Expected a three-part JWT");
      }
      expect(header).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(claims).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(signature).toMatch(/^[A-Za-z0-9_-]+$/);

      const decode = (value: string) => atob(value.replaceAll("-", "+").replaceAll("_", "/"));
      expect(JSON.parse(decode(header))).toEqual({ alg: "ES256", kid: "KEY1234567" });
      expect(JSON.parse(decode(claims))).toEqual({
        iss: "TEAM123456",
        iat: Math.floor(millis / 1000),
        exp: Math.floor(millis / 1000) + 300,
      });
      const bytes = Uint8Array.from(decode(signature), (character) => character.charCodeAt(0));
      expect(bytes).toHaveLength(64);
      expect(
        await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          generated.publicKey,
          bytes,
          new TextEncoder().encode(`${header}.${claims}`),
        ),
      ).toBe(true);
    }
  });

  it.each([
    { teamId: "" },
    { teamId: "team123456" },
    { teamId: "TEAM123456\n" },
    { teamId: "TEAM12345!" },
    { teamId: "TEAM1234567" },
    { keyId: "" },
    { keyId: "key1234567" },
    { keyId: "KEY1234567\n" },
    { keyId: "KEY123456!" },
    { keyId: "KEY12345678" },
    { privateKey: Redacted.make("") },
  ])("rejects invalid credential fields without retaining their values: %o", async (invalid) => {
    const result = await Effect.runPromise(
      developerToken({ ...credentials, ...invalid }).pipe(Effect.result),
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toBeInstanceOf(AppleAuthError);
      expect(result.failure.phase).toBe("credentials");
      expect(JSON.stringify(result.failure)).not.toContain("invalid-private-key-canary");
      expect(result.failure.message).toBe("Apple Music developer authentication failed.");
      expect(result.failure).not.toHaveProperty("cause");
    }
  });

  it.each([
    "invalid-private-key-canary",
    "-----BEGIN PRIVATE KEY-----\nYWJj\n-----END PRIVATE KEY-----",
    "-----BEGIN PRIVATE KEY-----\n%%%\n-----END PRIVATE KEY-----",
  ])("returns a safe tagged failure for malformed PKCS8", async (privateKey) => {
    const result = await Effect.runPromise(
      developerToken({ ...credentials, privateKey: Redacted.make(privateKey) }).pipe(Effect.result),
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toBeInstanceOf(AppleAuthError);
      expect(result.failure._tag).toBe("AppleAuthError");
      expect(result.failure.phase).toBe("key_import");
      expect(JSON.stringify(result.failure)).not.toContain(privateKey);
      expect(String(result.failure)).not.toContain(privateKey);
      expect(result.failure).not.toHaveProperty("cause");
    }
  });

  it("rejects a private key on the wrong curve without exposing it", async () => {
    const generated = await generatedCredentials("P-384");
    const result = await Effect.runPromise(
      developerToken(generated.credentials).pipe(Effect.result),
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.phase).toBe("key_import");
      expect(JSON.stringify(result.failure)).not.toContain(
        Redacted.value(generated.credentials.privateKey),
      );
      expect(result.failure).not.toHaveProperty("cause");
    }
  });
});
