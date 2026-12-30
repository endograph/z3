import * as Effect from "effect/Effect";

/**
 * Runs `work` for as long as `allowed` holds, asked every second and again before the result is
 * handed over.
 */
export const whileAllowed = <A, B, E, R, E2, R2>(
  work: Effect.Effect<A, E, R>,
  allowed: Effect.Effect<boolean, E2, R2>,
  refused: B,
) => {
  const holds = allowed.pipe(Effect.orElseSucceed(() => false));
  return Effect.raceFirst(
    Effect.zipWith(work, holds, (result, yes) => (yes ? result : refused)),
    holds.pipe(
      Effect.delay("1 second"),
      Effect.repeat({ until: (yes) => !yes }),
      Effect.as(refused),
    ),
  );
};
