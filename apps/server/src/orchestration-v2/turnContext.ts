import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

type Runtime = ProviderAdapter.ProviderAdapterSessionRuntime;

/** Text an agent reads before a prompt, and what to record once the provider has it. */
export interface TurnContext {
  readonly text: string;
  readonly sent: Effect.Effect<void>;
}

/**
 * Puts context in front of each prompt of a session. `makeLoad` runs once per session, so what it
 * remembers ends with the agent that was told. The provider gets the context; the thread does not.
 */
export const prependToTurns = (
  makeLoad: () => (
    input: ProviderAdapter.ProviderAdapterTurnInput,
  ) => Effect.Effect<TurnContext | null>,
) => {
  // Every turn opens its session again and gets the live one; only a new one starts over.
  const opened = new WeakMap<Runtime, Runtime>();
  return (runtime: Runtime): Runtime => {
    const known = opened.get(runtime);
    if (known !== undefined) return known;
    const load = makeLoad();
    const wrapped: Runtime = {
      ...runtime,
      startTurn: Effect.fnUntraced(function* (input) {
        // A slash command must stay the first thing the provider reads; the next prompt catches up.
        const context = input.message.text.startsWith("/") ? null : yield* load(input);
        if (context === null) return yield* runtime.startTurn(input);
        const text = `${context.text}\n\n`;
        let reached = true;
        yield* runtime.startTurn({
          ...input,
          message: { ...input.message, text: `${text}${input.message.text}` },
          inlineContextLength: (input.inlineContextLength ?? 0) + text.length,
          ...(input.bareCommand === undefined
            ? {}
            : {
                bareCommand: {
                  ...input.bareCommand,
                  onSend: Effect.andThen(
                    Effect.sync(() => void (reached = false)),
                    input.bareCommand.onSend,
                  ),
                },
              }),
        });
        if (reached) yield* context.sent;
      }),
    };
    opened.set(runtime, wrapped);
    return wrapped;
  };
};
