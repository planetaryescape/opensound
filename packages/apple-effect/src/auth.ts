import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export interface AppleCredentials {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: Redacted.Redacted<string>;
}

export class AppleAuthError extends Data.TaggedError("AppleAuthError")<{
  readonly phase: "credentials" | "key_import" | "sign";
}> {
  override readonly message = "Apple Music developer authentication failed.";
}

const identifier = Schema.String.check(
  Schema.isBetweenLength(10, 10),
  Schema.isPattern(/^[A-Z0-9]+$/),
);

const credentialsSchema = Schema.Struct({
  teamId: identifier,
  keyId: identifier,
  privateKey: Schema.Redacted(Schema.NonEmptyString),
});

const base64url = (value: string): string =>
  btoa(value).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export const developerToken: (
  credentials: AppleCredentials,
) => Effect.Effect<Redacted.Redacted<string>, AppleAuthError> = Effect.fnUntraced(function* (
  credentials: AppleCredentials,
) {
  const validated = yield* Schema.decodeUnknownEffect(credentialsSchema)(credentials).pipe(
    Effect.mapError(() => new AppleAuthError({ phase: "credentials" })),
  );

  const key = yield* Effect.tryPromise({
    try: () => {
      const pem = Redacted.value(validated.privateKey)
        .replace("-----BEGIN PRIVATE KEY-----", "")
        .replace("-----END PRIVATE KEY-----", "")
        .replaceAll(/\s/g, "");

      return crypto.subtle.importKey(
        "pkcs8",
        Uint8Array.from(atob(pem), (character) => character.charCodeAt(0)),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"],
      );
    },
    catch: () => new AppleAuthError({ phase: "key_import" }),
  });

  const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  const header = base64url(JSON.stringify({ alg: "ES256", kid: validated.keyId }));
  const claims = base64url(JSON.stringify({ iss: validated.teamId, iat: now, exp: now + 300 }));
  const unsigned = `${header}.${claims}`;
  const signature = yield* Effect.tryPromise({
    try: () =>
      crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        new TextEncoder().encode(unsigned),
      ),
    catch: () => new AppleAuthError({ phase: "sign" }),
  });

  return Redacted.make(
    `${unsigned}.${base64url(String.fromCharCode(...new Uint8Array(signature)))}`,
  );
});
