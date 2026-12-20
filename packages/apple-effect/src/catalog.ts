import { Context, Data, Effect, Layer, Redacted, Schema } from "effect";
import {
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { Artwork, Resource } from "./resources";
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
    artwork: Schema.optionalKey(Artwork),
    isrc: Schema.optionalKey(Isrc),
    durationInMillis: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    trackNumber: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    releaseDate: Schema.optionalKey(Schema.String),
  }),
});
export interface Song extends Schema.Schema.Type<typeof Song> {}

const Songs = Schema.Struct({ data: Schema.Array(Song) });
const validStorefront = Schema.is(Storefront);
const validId = Schema.is(SongId);
const validIsrc = Schema.is(Isrc);

export class AppleInputError extends Data.TaggedError("AppleInputError")<{
  readonly field: "storefront" | "id" | "isrcs" | "offset" | "limit" | "kind";
}> {}

export class AppleHttpError extends Data.TaggedError("AppleHttpError")<{
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;
}> {}

export class AppleTransportError extends Data.TaggedError("AppleTransportError") {}
export class AppleResponseError extends Data.TaggedError("AppleResponseError") {}

export interface CatalogOptions {
  readonly token: Effect.Effect<Redacted.Redacted<string>, AppleAuthError>;
}

export type CatalogError =
  | AppleAuthError
  | AppleInputError
  | AppleHttpError
  | AppleTransportError
  | AppleResponseError;

export class AppleCatalog extends Context.Service<
  AppleCatalog,
  {
    readonly song: (storefront: string, id: string) => Effect.Effect<Song, CatalogError>;
    readonly resource: (
      storefront: string,
      kind: "songs" | "albums" | "artists",
      id: string,
    ) => Effect.Effect<Resource, CatalogError>;
    readonly songsByIsrc: (
      storefront: string,
      isrcs: readonly string[],
    ) => Effect.Effect<readonly Song[], CatalogError>;
  }
>()("apple-effect/AppleCatalog") {}

const retryAfter = (value: string | undefined) => {
  const seconds = value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
  return Number.isSafeInteger(seconds) ? seconds : undefined;
};

export interface ListenerOptions extends CatalogOptions {
  readonly userToken: Effect.Effect<Redacted.Redacted<string>, AppleAuthError>;
}

export const makeReader = (options: CatalogOptions, userToken?: ListenerOptions["userToken"]) =>
  Effect.gen(function* () {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    return <A>(url: URL, schema: Schema.Codec<A, unknown>) =>
      Effect.gen(function* () {
        const bearer = yield* options.token;
        const request = HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(bearer));
        const authenticated = userToken
          ? HttpClientRequest.setHeader(
              request,
              "Music-User-Token",
              Redacted.value(yield* userToken),
            )
          : request;
        const names = yield* Headers.CurrentRedactedNames;
        return yield* client.execute(authenticated).pipe(
          Effect.mapError(() => new AppleTransportError()),
          Effect.flatMap(
            HttpClientResponse.matchStatus({
              200: (response) =>
                HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                  Effect.mapError(() => new AppleResponseError()),
                ),
              orElse: ({ status, headers }) =>
                Effect.fail(
                  new AppleHttpError({
                    status,
                    retryAfterSeconds: retryAfter(headers["retry-after"]),
                  }),
                ),
            }),
          ),
          Effect.provideService(Headers.CurrentRedactedNames, [...names, "music-user-token"]),
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.scoped,
        );
      });
  });

export const catalogLayer = ({ token }: CatalogOptions) =>
  Layer.effect(
    AppleCatalog,
    Effect.gen(function* () {
      const read = yield* makeReader({ token });
      const request = Effect.fn("AppleMusic.catalog")((url: URL) =>
        Effect.map(read(url, Songs), (r) => r.data),
      );
      const resource = Effect.fn("AppleMusic.resource")(function* (
        storefront: string,
        kind: "albums" | "artists" | "songs",
        id: string,
      ) {
        if (!validStorefront(storefront))
          return yield* new AppleInputError({ field: "storefront" });
        if (!validId(id)) return yield* new AppleInputError({ field: "id" });
        if (!["songs", "albums", "artists"].includes(kind))
          return yield* new AppleInputError({ field: "kind" });
        const {
          data: [item],
        } = yield* read(
          new URL(`https://api.music.apple.com/v1/catalog/${storefront}/${kind}/${id}`),
          Schema.Struct({ data: Schema.Tuple([Resource]) }),
        );
        if (item.id !== id || item.type !== kind || !item.attributes)
          return yield* new AppleResponseError();
        return item;
      });

      const song = Effect.fn("AppleMusic.song")(function* (storefront: string, id: string) {
        if (!validStorefront(storefront))
          return yield* new AppleInputError({ field: "storefront" });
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
        if (!validStorefront(storefront))
          return yield* new AppleInputError({ field: "storefront" });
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

      return { song, songsByIsrc, resource };
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
