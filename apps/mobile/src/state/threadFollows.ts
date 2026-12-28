import { useAtomValue } from "@effect/atom-react";
import { createFollowReachAtoms } from "@t3tools/client-runtime/state/follows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { offersLinkedEnvironmentsAtom, peerLinkEnvironment } from "./peerLinks";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";
import { multiplayerEnvironment } from "./threads";

export const followReach = createFollowReachAtoms({
  connectedEnvironmentIdsAtom,
  graphAtom: multiplayerEnvironment.follows.graphAtom,
  linksAtom: Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      if (!get(offersLinkedEnvironmentsAtom(environmentId))) return [];
      const names = get(peerLinkEnvironment.names({ environmentId, input: {} }));
      return (
        AsyncResult.getOrElse(names, () => null)?.links.map((link) => link.environmentId) ?? []
      );
    }),
  ),
});

export const writableFollowersAtom = Atom.make((get) =>
  get(connectedEnvironmentIdsAtom).filter((id) =>
    get(multiplayerEnvironment.follows.set.permissionAtom(id)),
  ),
);

// Opening a thread menu should not subscribe to every connected machine's follow graph.
const supported = Atom.make((get) =>
  get(connectedEnvironmentIdsAtom).some(
    (id) =>
      get(serverEnvironment.configValueAtom(id))?.environment.capabilities.threadFollows === true,
  ),
);
export function useCanFollow(ref: ScopedThreadRef | null) {
  const available = useAtomValue(supported);
  return ref !== null && available;
}
