import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { SpotifyStorageError } from "../errors/SpotifyError";
import type { SpotifyCredentials } from "./SpotifyConfig";

export type SpotifyUserTokens = Required<SpotifyCredentials> & { readonly scope?: string };

export class SpotifyTokenStore extends Context.Service<
  SpotifyTokenStore,
  {
    readonly load: Effect.Effect<Option.Option<SpotifyUserTokens>, SpotifyStorageError>;
    readonly save: (tokens: SpotifyUserTokens) => Effect.Effect<void, SpotifyStorageError>;
    readonly clear: Effect.Effect<void, SpotifyStorageError>;
  }
>()("spotify-effect/SpotifyTokenStore") {}
