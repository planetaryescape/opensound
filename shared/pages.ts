import { Effect, Option, Stream } from "effect";

export function pages<A, E, R>(
  fetch: (offset: number) => Effect.Effect<
    {
      readonly items: readonly A[];
      readonly nextOffset: number | null;
    },
    E,
    R
  >,
) {
  return Stream.paginate(0, (offset) =>
    Effect.map(
      fetch(offset),
      ({ items, nextOffset }): readonly [readonly A[], Option.Option<number>] => [
        items,
        Option.fromNullishOr(nextOffset),
      ],
    ),
  );
}
