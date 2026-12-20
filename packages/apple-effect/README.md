# apple-effect

Server-side Apple Music catalogue and listener reads for Effect 4. Keep the MusicKit private key on the server. Catalogue reads use a developer token and require no listener sign-in.

```ts
import { Effect } from "effect";
import {
  AppleCatalog,
  catalogLayer,
  developerToken,
  type AppleCredentials,
} from "@planetaryescape/opensound/apple-effect";

export const lookup = (credentials: AppleCredentials) => {
  const live = catalogLayer({ token: developerToken(credentials) });
  return AppleCatalog.use((catalog) => catalog.songsByIsrc("za", ["USQE92100257"])).pipe(
    Effect.provide(live),
  );
};
```

Supply `teamId`, `keyId` and a PKCS#8 PEM `privateKey` wrapped with `Redacted.make`. The token effect signs a five-minute ES256 JWT each time it runs. You can supply your own effect returning a redacted token.

- `song("za", "1425245232")` fetches a single Apple song by ID and checks the returned ID.
- `songsByIsrc("za", codes)` accepts 1 to 25 distinct uppercase recording codes without hyphens. It keeps all returned editions. Compare `attributes.isrc`, album, artist, track position and duration before selecting a recording. Missing codes can yield no results.

Use a lowercase two-letter storefront. Handle `AppleInputError`, `AppleAuthError`, `AppleTransportError`, `AppleHttpError` and `AppleResponseError` in the Effect error channel. HTTP failures expose the status and any numeric `Retry-After` delay in seconds. The caller controls retries.

`catalog.resource("za", "albums", id)` accepts albums, artists or songs and checks the returned type and ID. `appleMusicLink` removes tracking parameters and resolves album links with a song selection. `artworkUrl` expands public image templates and rejects signed URLs.

## Listener reads

Supply two effects that return redacted tokens. Obtain the listener's Music User Token through MusicKit consent. Keep both tokens out of client responses and logs.

```ts
import { Effect, Redacted, Stream } from "effect";
import { AppleListener, listenerLayer } from "@planetaryescape/opensound/apple-effect";

export function firstSongs(developer: Redacted.Redacted<string>, user: Redacted.Redacted<string>) {
  return AppleListener.use((listener) =>
    listener.library("songs").pipe(Stream.take(50), Stream.runCollect),
  ).pipe(
    Effect.provide(
      listenerLayer({ token: Effect.succeed(developer), userToken: Effect.succeed(user) }),
    ),
  );
}
```

`libraryPage(kind, offset, limit)` returns `items`, `nextOffset` and the provider's optional `total`. Use songs, albums, artists or playlists. Catalog relationships can be absent. Library items and playlists are private inputs. Check visibility before displaying them.

`storefront()`, `heavyRotation()` and `recentlyPlayed()` use the listener grant. Recent tracks preserve order and repeats. Apple supplies no exact listening times here.

Both provider entry points expose `reconcileWindow` (ordered ID overlap, zero for a matching prefix, null for insufficient evidence), `recordingMatch` (ISRC match, metadata candidate or unknown), and `qualifiesForScrobble` (milliseconds, null for insufficient evidence). A recording match alone cannot identify a particular play.

Apple references: [developer tokens](https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens), [ISRC lookup](https://developer.apple.com/documentation/applemusicapi/get-multiple-catalog-songs-by-isrc).
