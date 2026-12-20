# apple-effect

Server-side Apple Music catalogue lookups for Effect 4. Keep the MusicKit private key on the server. Catalogue reads use a developer token and require no listener sign-in.

```ts
import { Effect } from "effect";
import { AppleCatalog, catalogLayer, developerToken, type AppleCredentials } from "@planetaryescape/opensound/apple-effect";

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

Apple references: [developer tokens](https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens), [ISRC lookup](https://developer.apple.com/documentation/applemusicapi/get-multiple-catalog-songs-by-isrc).
