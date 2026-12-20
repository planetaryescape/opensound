import { Effect, Redacted, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect, it } from "vitest";
import {
  AppleCatalog,
  AppleListener,
  appleMusicLink,
  artworkUrl,
  catalogLayer,
  listenerLayer,
  qualifiesForScrobble,
  recordingMatch,
  reconcileWindow,
} from "./index";

const token = Effect.succeed(Redacted.make("developer"));
const layer = listenerLayer({ token, userToken: Effect.succeed(Redacted.make("listener-secret")) });
const run = <A, E>(
  effect: Effect.Effect<A, E, AppleListener>,
  send: (url: URL, init: RequestInit) => Promise<Response>,
) =>
  effect.pipe(
    Effect.provide(layer),
    Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
      send(new URL(input instanceof Request ? input.url : input), init ?? {}),
    ),
    Effect.runPromise,
  );

it("preserves ordered observations, isolates grants and decodes personalized endpoints", async () => {
  const song = { type: "songs", id: "12", attributes: { name: "title" } };
  const result = await run(
    AppleListener.use((l) => Effect.all([l.recentlyPlayed(), l.storefront(), l.heavyRotation()])),
    async (url, init) => {
      expect(init.redirect).toBe("error");
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer developer");
      expect(headers.get("music-user-token")).toBe("listener-secret");
      if (url.pathname.endsWith("/storefront"))
        return Response.json({ data: [{ type: "storefronts", id: "za" }] });
      if (url.pathname.endsWith("/heavy-rotation")) return Response.json({ data: [] });
      expect(url.search).toBe("?types=songs&limit=30");
      return Response.json({ data: [song, song] });
    },
  );
  expect(result).toEqual([[song, song], "za", []]);
});

it("streams only as far as requested and retains catalog relationships", async () => {
  const offsets: string[] = [];
  const result = await run(
    AppleListener.use((l) => l.library("songs", 1).pipe(Stream.take(2), Stream.runCollect)),
    async (url) => {
      const offset = url.searchParams.get("offset") ?? "";
      offsets.push(offset);
      expect(url.searchParams.get("include")).toBe("catalog");
      return Response.json({
        data: [
          {
            id: offset,
            type: "library-songs",
            relationships: { catalog: { data: [{ type: "songs", id: "123" }] } },
          },
        ],
        next: `/v1/me/library/songs?offset=${Number(offset) + 1}`,
      });
    },
  );
  expect(offsets).toEqual(["0", "1"]);
  expect(result[1]?.relationships?.catalog?.data[0]?.id).toBe("123");
});

it.each([
  "https://example.org/v1/me/library/songs?offset=1",
  "?offset=0",
  "?offset=2",
  "/v1/me/library/artists?offset=1",
])("rejects invalid continuation %s", async (next) => {
  const error = await run(
    AppleListener.use((l) => l.libraryPage("songs")).pipe(Effect.flip),
    async () => Response.json({ data: [{ type: "library-songs", id: "1" }], next }),
  );
  expect(error._tag).toBe("AppleResponseError");
});

it("reports authorization and throttling without returning credentials or response bodies", async () => {
  for (const status of [401, 403, 429]) {
    const error = await run(
      AppleListener.use((l) => l.recentlyPlayed()).pipe(Effect.flip),
      async () => new Response("listener-secret", { status, headers: { "retry-after": "42" } }),
    );
    expect(error).toMatchObject({ _tag: "AppleHttpError", status, retryAfterSeconds: 42 });
    expect(JSON.stringify(error)).not.toContain("listener-secret");
  }
});

it("checks resource identity and keeps personalized credentials out of catalog calls", async () => {
  for (const kind of ["albums", "artists"]) {
    const result = await AppleCatalog.use((c) =>
      c.resource("za", kind === "albums" ? "albums" : "artists", "12"),
    ).pipe(
      Effect.provide(catalogLayer({ token })),
      Effect.provideService(FetchHttpClient.Fetch, async (_, init) => {
        expect(new Headers(init?.headers).has("music-user-token")).toBe(false);
        return Response.json({ data: [{ type: kind, id: "12", attributes: { name: "test" } }] });
      }),
      Effect.runPromise,
    );
    expect(result.type).toBe(kind);
  }
});

it("canonicalizes shared tracks and refuses private image parameters", () => {
  expect(appleMusicLink("https://music.apple.com/za/album/title/12?i=31&tracking=1")?.url).toBe(
    "https://music.apple.com/za/song/31",
  );
  expect(appleMusicLink("https://music.apple.com.example.org/za/song/31")).toBeNull();
  const template = "https://is1.mzstatic.com/image/a/{w}x{h}.jpg";
  expect(artworkUrl(template, 240)).toContain("240x240");
  expect(artworkUrl(`${template}?private`, 240)).toBeNull();
});

it("distinguishes repeats, varying tails, weak overlaps and unknown listening time", () => {
  const songs = Array.from({ length: 30 }, (_, i) => ({ id: String(i) }));
  expect(reconcileWindow(songs, songs.slice(0, 27))).toBe(0);
  expect(reconcileWindow(songs.slice(0, 27), songs)).toBe(0);
  expect(reconcileWindow(songs, [{ id: "0" }, ...songs])).toBe(1);
  expect(reconcileWindow(songs, [{ id: "1" }, { id: "0" }])).toBeNull();
  expect(qualifiesForScrobble(30_000, 30_000)).toBe(false);
  expect(qualifiesForScrobble(60_001, 30_000)).toBe(false);
  expect(qualifiesForScrobble(60_000, 30_000)).toBe(true);
  expect(qualifiesForScrobble(600_000, 240_000)).toBe(true);
  expect(qualifiesForScrobble(600_000, null)).toBeNull();
});

it("keeps metadata candidates distinct from recording code matches", () => {
  const track = { title: "A", artist: "B", durationMs: 65000, isrc: "USQE92100257" };
  expect(recordingMatch(track, { ...track, isrc: "us-qe9-21-00257" })).toBe("isrc");
  expect(recordingMatch(track, { ...track, isrc: "USQE92100258" })).toBe("unknown");
  expect(recordingMatch(track, { ...track, isrc: null })).toBe("candidate");
  expect(recordingMatch(track, { ...track, title: "A (Live)", isrc: null })).toBe("unknown");
});
