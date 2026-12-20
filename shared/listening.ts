type Window = readonly { readonly id: string }[];

export function reconcileWindow(before: Window, after: Window): number | null {
  if (!before.length || !after.length) return null;
  for (let start = 0; start < after.length; start++) {
    const overlap = Math.min(before.length, after.length - start);
    if (after.slice(start, start + overlap).every((song, i) => song.id === before[i]?.id)) {
      if (start > 0 && overlap < 2 && before.length > 1) return null;
      return start;
    }
  }
  return null;
}

export interface Recording {
  readonly isrc?: string | null;
  readonly title: string;
  readonly artist: string;
  readonly durationMs?: number | null;
}

const normalize = (text: string) => text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const code = (value: string | null | undefined) => {
  const id = value?.trim().toUpperCase().replaceAll("-", "");
  return id && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(id) ? id : undefined;
};

export function recordingMatch(a: Recording, b: Recording): "isrc" | "candidate" | "unknown" {
  const left = code(a.isrc);
  const right = code(b.isrc);
  if (left && right) return left === right ? "isrc" : "unknown";
  if (
    !a.durationMs ||
    !b.durationMs ||
    Math.min(a.durationMs, b.durationMs) <= 0 ||
    Math.abs(a.durationMs - b.durationMs) > 2000
  )
    return "unknown";
  return normalize(a.title) &&
    normalize(a.artist) &&
    normalize(a.title) === normalize(b.title) &&
    normalize(a.artist) === normalize(b.artist)
    ? "candidate"
    : "unknown";
}

export function qualifiesForScrobble(
  durationMs: number | null,
  listenedMs: number | null,
): boolean | null {
  if (durationMs === null || !Number.isSafeInteger(durationMs) || durationMs <= 0) return null;
  if (durationMs <= 30_000) return false;
  if (listenedMs === null || !Number.isSafeInteger(listenedMs) || listenedMs < 0) return null;
  return listenedMs >= Math.min(durationMs / 2, 240_000);
}
