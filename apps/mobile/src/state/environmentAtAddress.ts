import { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";

/** What answers at an address someone is asked to join. Only the question is sent. */
export const environmentAtAddressAtom = Atom.family((host: string) =>
  connectionAtomRuntime
    .atom(
      ConnectionOnboarding.ConnectionOnboarding.pipe(
        Effect.flatMap((onboarding) => onboarding.describe(host)),
      ),
    )
    .pipe(Atom.withLabel("mobile:environment-at-address")),
);
