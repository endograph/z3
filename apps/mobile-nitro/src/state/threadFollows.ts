import { createFollowReachAtoms } from "@t3tools/client-runtime/state/follows";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { connectedEnvironmentIdsAtom } from "./threadList.ts";
import { serverEnvironment } from "./server.ts";
import { peerLinkEnvironment } from "./peerLinks.ts";
import { multiplayerEnvironment } from "./multiplayer.ts";
import { follows } from "./threadSharing.ts";

export const supportsFollows = Atom.make((get) =>
  get(connectedEnvironmentIdsAtom).some(
    (id) =>
      get(serverEnvironment.configValueAtom(id))?.environment.capabilities.threadFollows === true,
  ),
);
export const followReach = createFollowReachAtoms({
  connectedEnvironmentIdsAtom,
  graphAtom: follows.graphAtom,
  linksAtom: Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      if (!offersLinkedEnvironments(get(serverEnvironment.configValueAtom(environmentId))))
        return [];
      const names = get(peerLinkEnvironment.names({ environmentId, input: {} }));
      return (
        AsyncResult.getOrElse(names, () => null)?.links.map((link) => link.environmentId) ?? []
      );
    }),
  ),
});
export const followMachines = Atom.make(
  (get) =>
    new Map(
      get(connectedEnvironmentIdsAtom).map(
        (id) =>
          [
            id,
            {
              writable: get(follows.set.permissionAtom(id)),
              state: get(multiplayerEnvironment.stateAtom(id)),
              acts: get(follows.graphAtom(id))?.acts,
            },
          ] as const,
      ),
    ),
);
