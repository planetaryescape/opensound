import { Schema } from "effect";

export const Artwork = Schema.Struct({ url: Schema.String });
export const Attributes = Schema.Struct({
  name: Schema.NonEmptyString,
  artistName: Schema.optionalKey(Schema.String),
  albumName: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  artwork: Schema.optionalKey(Artwork),
  isrc: Schema.optionalKey(Schema.String),
  durationInMillis: Schema.optionalKey(Schema.Int),
  isPublic: Schema.optionalKey(Schema.Boolean),
  public: Schema.optionalKey(Schema.Boolean),
  hasCatalog: Schema.optionalKey(Schema.Boolean),
  playParams: Schema.optionalKey(Schema.Struct({ catalogId: Schema.optionalKey(Schema.String) })),
});
export const Resource = Schema.Struct({
  id: Schema.NonEmptyString,
  type: Schema.NonEmptyString,
  attributes: Schema.optionalKey(Attributes),
});
export interface Resource extends Schema.Schema.Type<typeof Resource> {}

export function artworkUrl(template: string, width: number, height = width) {
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0)) return null;
  const url = template.replaceAll("{w}", String(width)).replaceAll("{h}", String(height));
  return /^https:\/\/[a-z0-9-]+\.mzstatic\.com\/image\/[a-zA-Z0-9_.%/-]+$/.test(url) ? url : null;
}

export function appleMusicLink(input: string, fallback?: string) {
  const match =
    /^https:\/\/music\.apple\.com\/(?:([a-z]{2})\/)?(song|artist|album)\/(?:[^/?#\\\s]+\/)?([1-9]\d*)\/?(?:\?([^#]*))?$/.exec(
      input,
    );
  if (!match) return null;
  const [, storefront = fallback, kind, id, query] = match;
  if (
    !storefront ||
    !/^[a-z]{2}$/.test(storefront) ||
    !id ||
    (kind !== "album" && kind !== "artist" && kind !== "song")
  )
    return null;
  const ids = new URLSearchParams(query).getAll("i");
  if (kind === "album" && ids.length) {
    if (ids.length !== 1 || !ids[0] || !/^[1-9]\d*$/.test(ids[0])) return null;
    return {
      storefront,
      kind: "song",
      id: ids[0],
      url: `https://music.apple.com/${storefront}/song/${ids[0]}`,
    };
  }
  return { storefront, kind, id, url: `https://music.apple.com/${storefront}/${kind}/${id}` };
}
