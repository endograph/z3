import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";

type Request = { readonly id: number; readonly environmentId: EnvironmentId };

const atom = Atom.make<Request | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("share-commons:dialog"),
);
let id = 0;

/** Even the same commons can open the dialog again from another window. */
export const shareCommonsDialog = {
  atom,
  open: (environmentId: EnvironmentId) => appAtomRegistry.set(atom, { id: ++id, environmentId }),
  close: (request: Request) => {
    if (appAtomRegistry.get(atom) === request) appAtomRegistry.set(atom, null);
  },
};
