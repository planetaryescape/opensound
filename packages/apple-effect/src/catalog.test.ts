import { Effect, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect, it } from "vitest";
import { AppleCatalog, catalogLayer } from "./index";

const isrc = "USQE92100257";
const song = {
  id: "123",
  type: "songs",
  attributes: {
    name: "Summertime",
    artistName: "Ella Fitzgerald & Louis Armstrong",
    albumName: "Porgy and Bess",
    url: "https://music.apple.com/za/album/summertime/100?i=123",
    durationInMillis: 298133,
    trackNumber: 2,
    isrc,
  },
};
const catalog = (send: (url: URL, init: RequestInit) => Promise<Response>) => {
  const layer = catalogLayer({ token: Effect.succeed(Redacted.make("test-token")) });
  const run = <A, E>(lookup: Effect.Effect<A, E, AppleCatalog>) =>
    lookup.pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
        send(new URL(input instanceof Request ? input.url : input), init ?? {}),
      ),
    );
  return {
    song: (storefront: string, id: string) => run(AppleCatalog.use((c) => c.song(storefront, id))),
    songsByIsrc: (storefront: string, codes: readonly string[]) =>
      run(AppleCatalog.use((c) => c.songsByIsrc(storefront, codes))),
  };
};

const failure = (lookup: Effect.Effect<unknown, unknown>) => Effect.runPromise(Effect.flip(lookup));

describe("Apple Music catalogue", () => {
  it("keeps every edition and sends one storefront-scoped query for distinct codes", async () => {
    const requests: URL[] = [];
    const other = {
      ...song,
      id: "456",
      attributes: {
        ...song.attributes,
        albumName: "Compilation",
        url: "https://music.apple.com/za/song/456",
      },
    };
    const client = catalog(async (url) => {
      requests.push(url);
      return Response.json({ data: [song, other] });
    });
    const songs = await Effect.runPromise(client.songsByIsrc("za", [isrc, isrc, "GBABC2400001"]));
    expect(songs).toEqual([song, other]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.pathname).toBe("/v1/catalog/za/songs");
    expect(requests[0]?.searchParams.get("filter[isrc]")).toBe(`${isrc},GBABC2400001`);
  });

  it("authenticates only to Apple and rejects redirects", async () => {
    const requests: Request[] = [];
    const client = catalog(async (url, init) => {
      requests.push(new Request(url, init));
      return Response.json({ data: [song] });
    });
    expect(await Effect.runPromise(client.song("za", "123"))).toEqual(song);
    expect(requests[0]?.url).toBe("https://api.music.apple.com/v1/catalog/za/songs/123");
    expect(requests[0]?.redirect).toBe("error");
    expect(requests[0]?.headers.get("Authorization")).toBe("Bearer test-token");
  });

  it("returns an empty collection for an unmatched code", async () => {
    const client = catalog(async () => Response.json({ data: [] }));
    expect(await Effect.runPromise(client.songsByIsrc("za", [isrc]))).toEqual([]);
  });

  it("rejects malformed inputs before sending requests", async () => {
    const client = catalog(async () => Response.json({ data: [] }));
    for (const lookup of [
      client.song("../", "123"),
      client.song("za", "123?i=4"),
      client.songsByIsrc("za", []),
      client.songsByIsrc("za", ["invalid"]),
      client.songsByIsrc(
        "za",
        Array.from({ length: 26 }, (_, i) => `GBABC24${String(i).padStart(5, "0")}`),
      ),
    ]) {
      expect(await failure(lookup)).toMatchObject({ _tag: "AppleInputError" });
    }
  });

  it("rejects unrelated IDs, unrelated codes and unsafe URLs", async () => {
    const client = catalog(async () => Response.json({ data: [song] }));
    const unsafe = catalog(async () =>
      Response.json({
        data: [
          {
            ...song,
            attributes: { ...song.attributes, url: "https://music.apple.com.example.org/" },
          },
        ],
      }),
    );
    for (const lookup of [
      client.song("za", "456"),
      client.songsByIsrc("za", ["GBABC2400001"]),
      unsafe.song("za", "123"),
    ]) {
      expect(await failure(lookup)).toMatchObject({ _tag: "AppleResponseError" });
    }
  });

  it("preserves rate limit hints without leaking the error body", async () => {
    const client = catalog(
      async () => new Response("private", { status: 429, headers: { "Retry-After": "45" } }),
    );
    const error = await Effect.runPromise(Effect.flip(client.song("za", "123")));
    expect(error).toMatchObject({ _tag: "AppleHttpError", status: 429, retryAfterSeconds: 45 });
    expect(JSON.stringify(error)).not.toContain("private");
  });

  it("distinguishes transport failures from bad JSON without exposing secrets", async () => {
    const offline = catalog(async () => {
      throw new Error("test-token");
    });
    const malformed = catalog(async () => new Response("not json"));
    const error = await Effect.runPromise(Effect.flip(offline.song("za", "123")));
    expect(error._tag).toBe("AppleTransportError");
    expect(JSON.stringify(error)).not.toContain("test-token");
    expect(await Effect.runPromise(Effect.flip(malformed.song("za", "123")))).toMatchObject({
      _tag: "AppleResponseError",
    });
  });
});
