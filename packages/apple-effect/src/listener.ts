import { Context, Effect, Layer, Schema, type Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { pages } from "../../../shared/pages";
import {
  AppleInputError,
  AppleResponseError,
  makeReader,
  type CatalogError,
  type ListenerOptions,
} from "./catalog";
import { Resource } from "./resources";

const kinds = Schema.Literals(["songs", "albums", "artists", "playlists"]);
export type LibraryKind = typeof kinds.Type;
export const LibraryResource = Schema.Struct({
  ...Resource.fields,
  relationships: Schema.optionalKey(
    Schema.Struct({
      catalog: Schema.optionalKey(Schema.Struct({ data: Schema.Array(Resource) })),
    }),
  ),
});
export interface LibraryResource extends Schema.Schema.Type<typeof LibraryResource> {}
const Page = Schema.Struct({
  data: Schema.Array(LibraryResource),
  next: Schema.optionalKey(Schema.String),
  meta: Schema.optionalKey(Schema.Struct({ total: Schema.optionalKey(Schema.Int) })),
});
export interface LibraryPage {
  readonly items: readonly LibraryResource[];
  readonly nextOffset: number | null;
  readonly total: number | undefined;
}
export class AppleListener extends Context.Service<
  AppleListener,
  {
    readonly recentlyPlayed: (limit?: number) => Effect.Effect<readonly Resource[], CatalogError>;
    readonly heavyRotation: () => Effect.Effect<readonly Resource[], CatalogError>;
    readonly storefront: () => Effect.Effect<string, CatalogError>;
    readonly libraryPage: (
      kind: LibraryKind,
      offset?: number,
      limit?: number,
    ) => Effect.Effect<LibraryPage, CatalogError>;
    readonly library: (
      kind: LibraryKind,
      limit?: number,
    ) => Stream.Stream<LibraryResource, CatalogError>;
  }
>()("apple-effect/AppleListener") {}

const endpoint = (path: string) => new URL(`https://api.music.apple.com/v1/me/${path}`);
const collection = Schema.Struct({ data: Schema.Array(Resource) });

export const listenerLayer = (options: ListenerOptions) =>
  Layer.effect(
    AppleListener,
    Effect.gen(function* () {
      const read = yield* makeReader(options, options.userToken);
      const recentlyPlayed = Effect.fn("AppleMusic.recentlyPlayed")(function* (limit = 30) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 30)
          return yield* new AppleInputError({ field: "limit" });
        const { data } = yield* read(
          endpoint(`recent/played/tracks?types=songs&limit=${limit}`),
          collection,
        );
        if (data.length > limit) return yield* new AppleResponseError();
        return data;
      });
      const heavyRotation = Effect.fn("AppleMusic.heavyRotation")(function* () {
        return (yield* read(endpoint("history/heavy-rotation"), collection)).data;
      });
      const storefront = Effect.fn("AppleMusic.storefront")(function* () {
        const { data } = yield* read(
          endpoint("storefront"),
          Schema.Struct({
            data: Schema.Tuple([
              Schema.Struct({
                type: Schema.Literal("storefronts"),
                id: Schema.String.check(Schema.isPattern(/^[a-z]{2}$/)),
              }),
            ]),
          }),
        );
        return data[0].id;
      });
      const libraryPage = Effect.fn("AppleMusic.libraryPage")(function* (
        kind: LibraryKind,
        offset = 0,
        limit = 100,
      ) {
        if (!Schema.is(kinds)(kind)) return yield* new AppleInputError({ field: "kind" });
        if (!Number.isSafeInteger(offset) || offset < 0)
          return yield* new AppleInputError({ field: "offset" });
        if (!Number.isInteger(limit) || limit < 1 || limit > 100)
          return yield* new AppleInputError({ field: "limit" });
        const url = endpoint(`library/${kind}?include=catalog&limit=${limit}&offset=${offset}`);
        const { data, next, meta } = yield* read(url, Page);
        if (data.length > limit || data.some((item) => item.type !== `library-${kind}`))
          return yield* new AppleResponseError();
        let nextOffset = null;
        if (next !== undefined) {
          const link = URL.parse(next, url);
          const offsets = link?.searchParams.getAll("offset");
          if (
            !link ||
            link.origin !== url.origin ||
            link.pathname !== url.pathname ||
            !data.length ||
            offsets?.length !== 1 ||
            offsets[0] !== String(offset + data.length)
          )
            return yield* new AppleResponseError();
          nextOffset = offset + data.length;
        }
        return { items: data, nextOffset, total: meta?.total };
      });
      return {
        recentlyPlayed,
        heavyRotation,
        storefront,
        libraryPage,
        library: (kind, limit) => pages((offset) => libraryPage(kind, offset, limit)),
      };
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
