import { Data, Effect, Redacted, Schema } from "effect";
import type { AppleAuthError } from "./auth";

const Storefront = Schema.String.check(Schema.isPattern(/^[a-z]{2}$/));
const SongId = Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/));
const Isrc = Schema.String.check(Schema.isPattern(/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/));
const SongUrl = Schema.String.check(Schema.isPattern(/^https:\/\/music\.apple\.com\/[^\s\\]+$/));

export const Song = Schema.Struct({
  id: SongId,
  type: Schema.Literal("songs"),
  attributes: Schema.Struct({
    name: Schema.NonEmptyString,
    artistName: Schema.NonEmptyString,
    albumName: Schema.NonEmptyString,
    url: SongUrl,
    isrc: Schema.optionalKey(Isrc),
    durationInMillis: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    trackNumber: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    releaseDate: Schema.optionalKey(Schema.String),
  }),
});
export interface Song extends Schema.Schema.Type<typeof Song> {}

const decodeSongs = Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Array(Song) }));
const validStorefront = Schema.is(Storefront);
const validId = Schema.is(SongId);
const validIsrc = Schema.is(Isrc);

export class AppleInputError extends Data.TaggedError("AppleInputError")<{
  readonly field: "storefront" | "id" | "isrcs";
}> {}

export class AppleHttpError extends Data.TaggedError("AppleHttpError")<{
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;
}> {}

export class AppleTransportError extends Data.TaggedError("AppleTransportError") {}
export class AppleResponseError extends Data.TaggedError("AppleResponseError") {}

export interface CatalogOptions {
  readonly token: Effect.Effect<Redacted.Redacted<string>, AppleAuthError>;
  readonly fetch?: (url: URL, init: RequestInit) => Promise<Response>;
}

const sendRequest = (url: URL, init: RequestInit) => globalThis.fetch(url, init);

export const makeCatalog = ({ token, fetch: send = sendRequest }: CatalogOptions) => {
  const request = Effect.fn("AppleMusic.catalog")(function* (url: URL) {
    const bearer = yield* token;
    const result = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await send(url, {
          signal,
          redirect: "error",
          headers: { Authorization: `Bearer ${Redacted.value(bearer)}` },
        });
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => undefined);
          return { status: response.status, retryAfter: response.headers.get("Retry-After") };
        }
        const json: unknown = await response.json().catch(() => undefined);
        return { json };
      },
      catch: () => new AppleTransportError(),
    });
    if (result.status !== undefined) {
      const value = result.retryAfter;
      const seconds = value !== null && /^\d+$/.test(value) ? Number(value) : undefined;
      return yield* new AppleHttpError({
        status: result.status,
        retryAfterSeconds: Number.isSafeInteger(seconds) ? seconds : undefined,
      });
    }
    const { data } = yield* decodeSongs(result.json).pipe(
      Effect.mapError(() => new AppleResponseError()),
    );
    return data;
  });

  const song = Effect.fn("AppleMusic.song")(function* (storefront: string, id: string) {
    if (!validStorefront(storefront)) return yield* new AppleInputError({ field: "storefront" });
    if (!validId(id)) return yield* new AppleInputError({ field: "id" });
    const data = yield* request(
      new URL(`https://api.music.apple.com/v1/catalog/${storefront}/songs/${id}`),
    );
    const [item] = data;
    if (data.length !== 1 || item?.id !== id) return yield* new AppleResponseError();
    return item;
  });

  const songsByIsrc = Effect.fn("AppleMusic.songsByIsrc")(function* (
    storefront: string,
    isrcs: readonly string[],
  ) {
    if (!validStorefront(storefront)) return yield* new AppleInputError({ field: "storefront" });
    const codes = new Set(isrcs);
    if (codes.size === 0 || codes.size > 25 || !isrcs.every(validIsrc)) {
      return yield* new AppleInputError({ field: "isrcs" });
    }
    const url = new URL(`https://api.music.apple.com/v1/catalog/${storefront}/songs`);
    url.searchParams.set("filter[isrc]", Array.from(codes).join(","));
    const data = yield* request(url);
    if (data.some(({ attributes }) => !attributes.isrc || !codes.has(attributes.isrc))) {
      return yield* new AppleResponseError();
    }
    return data;
  });

  return { song, songsByIsrc };
};
