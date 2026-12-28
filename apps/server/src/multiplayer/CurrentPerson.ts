import type { MemberId } from "@t3tools/contracts/multiplayer";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface Person {
  readonly id: MemberId;
  readonly name: string;
}

/** Whom a fiber works for in a commons. Undefined is T3 Code itself, or a personal one. */
export const CurrentPerson = Context.Reference<Person | undefined>("t3/multiplayer/CurrentPerson", {
  defaultValue: () => undefined,
});

export const runAs =
  (person: Person | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, CurrentPerson, person);
