import {
  hasThreadLinks,
  parseThreadLinks,
  type ParsedThreadLinks,
} from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

const SLICE_MS = 4;
const empty = Atom.make<ParsedThreadLinks | null>(null);

/** Scope the parse to the mounted message. A global family would retain every streamed prefix on Hermes. */
export function createThreadLinksAtom(markdown: string, appOrigins?: ReadonlyArray<string>) {
  if (!hasThreadLinks(markdown, appOrigins)) return empty;
  return Atom.make(
    Effect.gen(function* () {
      const task = parseThreadLinks(markdown, appOrigins);
      let deadline = performance.now() + SLICE_MS;
      let step = task.next();
      while (!step.done) {
        if (performance.now() >= deadline) {
          // Yield to the native event loop. A microtask would still block the next paint.
          yield* Effect.sleep(1);
          deadline = performance.now() + SLICE_MS;
        }
        step = task.next();
      }
      return step.value;
    }),
  ).pipe(
    Atom.setIdleTTL(0),
    Atom.map((result) => AsyncResult.getOrElse(result, () => null)),
  );
}
