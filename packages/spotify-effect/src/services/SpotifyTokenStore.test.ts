import { Effect, Layer, Option, Schema } from "effect";
import { expect, it } from "vitest";
import { SpotifyStorageError } from "../errors/SpotifyError";
import { makeSpotifyLayer } from "../makeSpotifyLayer";
import { makeTestHttpClient } from "../test/TestHttpClient";
import { SpotifyRequest } from "./SpotifyRequest";
import { SpotifyTokenStore, type SpotifyUserTokens } from "./SpotifyTokenStore";

const read = Effect.gen(function* () {
  const client = yield* SpotifyRequest;
  return yield* client.getJsonWithSchema("/me/player", Schema.String);
});

function fixture(refresh: () => Response, expires = 0, failSave = false) {
  let saved: SpotifyUserTokens = {
    accessToken: "initial",
    refreshToken: "old",
    accessTokenExpiresAt: expires,
  };
  const { layer, requests } = makeTestHttpClient((request) => {
    if (request.url.includes("/api/token")) return refresh();
    if (request.headers.authorization === "Bearer initial")
      return Response.json({}, { status: 401 });
    return Response.json(request.headers.authorization);
  });
  const live = makeSpotifyLayer({
    clientId: "test",
    httpClientLayer: layer,
    tokenStoreLayer: Layer.succeed(SpotifyTokenStore, {
      load: Effect.sync(() => Option.some(saved)),
      save: (tokens) =>
        failSave
          ? Effect.fail(new SpotifyStorageError({ operation: "save" }))
          : Effect.sync(() => {
              saved = tokens;
            }),
      clear: Effect.void,
    }),
  });
  return { live, requests, saved: () => saved };
}

it.each([undefined, "replacement"])(
  "saves refresh credentials (%s) before reuse across sessions",
  async (replacement) => {
    const { live, requests, saved } = fixture(() =>
      Response.json({
        access_token: "next",
        refresh_token: replacement,
        expires_in: 3600,
        token_type: "Bearer",
      }),
    );
    const results = await Effect.all([read, read], { concurrency: "unbounded" }).pipe(
      Effect.provide(live),
      Effect.runPromise,
    );
    expect(results).toEqual(["Bearer next", "Bearer next"]);
    expect(saved().refreshToken).toBe(replacement ?? "old");
    expect(await read.pipe(Effect.provide(live), Effect.runPromise)).toBe("Bearer next");
    expect(requests.filter((r) => r.url.includes("/api/token"))).toHaveLength(1);
  },
);

it("refreshes a rejected token once and persists its replacement", async () => {
  const { live, requests, saved } = fixture(
    () =>
      Response.json({
        access_token: "next",
        refresh_token: "replacement",
        expires_in: 3600,
        token_type: "Bearer",
      }),
    Date.now() + 3600000,
  );
  expect(await read.pipe(Effect.provide(live), Effect.runPromise)).toBe("Bearer next");
  expect(saved().refreshToken).toBe("replacement");
  expect(requests).toHaveLength(3);
});

it("fails before playback when persistence fails", async () => {
  const { live, requests } = fixture(
    () => Response.json({ access_token: "next", expires_in: 3600, token_type: "Bearer" }),
    0,
    true,
  );
  expect(await read.pipe(Effect.provide(live), Effect.flip, Effect.runPromise)).toMatchObject({
    _tag: "SpotifyStorageError",
    operation: "save",
  });
  expect(requests).toHaveLength(1);
});

it("distinguishes revoked grants from transient failures", async () => {
  const { live } = fixture(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
  expect(await read.pipe(Effect.provide(live), Effect.flip, Effect.runPromise)).toMatchObject({
    _tag: "SpotifyReauthorizationRequired",
  });
});
