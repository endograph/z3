import { useAtomValue } from "@effect/atom-react";

import { minuteTick } from "@t3tools/client-runtime/clock";
import { connectionCatalogDisplayUrl } from "@t3tools/client-runtime/connection";
import {
  createJoinedThreadAtom,
  createThreadFollowAtoms,
  createFollowedThreadLines,
  sourcesOf,
} from "@t3tools/client-runtime/state/follows";
import { reachableMachine } from "@t3tools/client-runtime/state/member-links";
import { threadPeople } from "@t3tools/client-runtime/state/thread-access";
import {
  createCanShareThreadAtom,
  createMarkedSharedAtom,
  createSharedWithYouAtom,
  inviteAddress,
  type InviteAddress,
} from "@t3tools/client-runtime/state/thread-sharing";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { useThreadGuestShare } from "../features/thread/ThreadGuestShare.tsx";
import { relayEnvironmentDiscovery } from "./cloud.ts";
import { environmentCatalog, environmentPresentations } from "./environments.ts";
import { invitations, multiplayerEnvironment } from "./multiplayer.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { environmentThreadShells, threadStateAtom } from "./threads.ts";
import { threadWatches } from "./threadWatches.ts";

/** What the thread list has under "Shared with you". */
export const sharedWithYouAtom = createSharedWithYouAtom({
  invitations,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  watchedRowsAtom: threadWatches.rowsAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
});

export const canShareThreadAtom = createCanShareThreadAtom({
  multiplayer: multiplayerEnvironment,
  configAtom: serverEnvironment.configValueAtom,
  guestSharePermissionAtom: serverEnvironment.createGuestShare.permissionAtom,
});

export const follows = createThreadFollowAtoms(connectionAtomRuntime, {
  isSupportedAtom: Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
          .threadFollows === true,
    ),
  ),
  threadStateAtom,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
});

export const followedThreadLines = createFollowedThreadLines({
  graphAtom: follows.graphAtom,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  threadShellAtom: environmentThreadShells.quietThreadShellAtom,
});
export const joinedThreadAtom = createJoinedThreadAtom({
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  graphAtom: follows.graphAtom,
  threadShellAtom: environmentThreadShells.quietThreadShellAtom,
});

/** Whether the thread follows others, which its owner is told before letting someone in. */
export const useIsFollowing = ({ environmentId, threadId }: ScopedThreadRef) =>
  useAtomValue(
    follows.graphAtom(environmentId),
    (graph) => (sourcesOf(graph, threadId)?.length ?? 0) > 0,
  );

const markedSharedAtom = createMarkedSharedAtom({ multiplayer: multiplayerEnvironment });

/** Whether a thread list marks the thread as shared. Cheap enough for every row. */
export const useIsMarkedShared = (threadRef: ScopedThreadRef): boolean =>
  useAtomValue(markedSharedAtom(threadRef));

const NEVER = () => () => undefined;

/** Who can open a thread besides the viewer. */
export function useThreadPeople(threadRef: ScopedThreadRef) {
  const { environmentId, threadId } = threadRef;
  const commons = useAtomValue(multiplayerEnvironment.stateAtom(environmentId));
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const guestShare = useThreadGuestShare(threadRef);
  const expires =
    guestShare !== null || (access?.entries.some(({ expiresAt }) => expiresAt !== null) ?? false);
  const minute = useSyncExternalStore(
    expires ? minuteTick.subscribe : NEVER,
    minuteTick.getSnapshot,
  );
  const now = Date.parse(`${minute}:00Z`);
  return {
    commons,
    access,
    people: threadPeople({ threadId, commons, access, guestShare, now }),
  };
}

export function readInviteAddress(environmentId: EnvironmentId): InviteAddress {
  const presentation = appAtomRegistry.get(
    environmentPresentations.presentationAtom(environmentId),
  );
  const machine = reachableMachine(
    environmentId,
    presentation,
    appAtomRegistry.get(relayEnvironmentDiscovery.stateValueAtom).environments,
  );
  return inviteAddress(
    machine?.urls ?? [],
    (presentation && connectionCatalogDisplayUrl(presentation.entry)) ?? "https://localhost",
  );
}
