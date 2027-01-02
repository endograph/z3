import { useAtomValue } from "@effect/atom-react";
import { threadPeople } from "@t3tools/client-runtime/state/thread-access";
import {
  createCanShareThreadAtom,
  createMarkedSharedAtom,
  inviteAddress,
  type InviteAddress,
} from "@t3tools/client-runtime/state/thread-sharing";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadGuestShare } from "@t3tools/contracts/guestShare";
import { isLocalLoopbackHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import * as Atom from "effect/reactivity/Atom";

import { useNowAfterDeadlines } from "../hooks/useDeadline";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { shareAddressesAtom } from "./copyLinks";
import { readEnvironment, readPrimaryEnvironmentId } from "./environments";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";
import { environmentThreadDetails, multiplayerEnvironment } from "./threads";

const NO_THREAD = Atom.make(null);
const selectGuestShare = (thread: EnvironmentThreadStructure | null) =>
  thread?.projection.thread.guestShare ?? null;

export function useThreadGuestShare(threadRef: ScopedThreadRef | null): ThreadGuestShare | null {
  return useAtomValue(
    threadRef === null ? NO_THREAD : environmentThreadDetails.quietThreadAtom(threadRef),
    selectGuestShare,
  );
}

export const canShareThreadAtom = createCanShareThreadAtom({
  multiplayer: multiplayerEnvironment,
  configAtom: serverEnvironment.configValueAtom,
  guestSharePermissionAtom: serverEnvironment.createGuestShare.permissionAtom,
});

const NOT_MARKED = Atom.make(false);
const markedSharedAtom = createMarkedSharedAtom({
  multiplayer: multiplayerEnvironment,
  primaryEnvironmentIdAtom,
});

/** Whether a thread list marks the thread as shared. Cheap enough for every row. */
export const useIsMarkedShared = (threadRef: ScopedThreadRef | null): boolean =>
  useAtomValue(threadRef === null ? NOT_MARKED : markedSharedAtom(threadRef));

/** Who can open a thread besides the viewer. */
export function useThreadPeople(threadRef: ScopedThreadRef | null, isDraft = false) {
  const commons = useAtomValue(
    threadRef === null ? NO_THREAD : multiplayerEnvironment.stateAtom(threadRef.environmentId),
  );
  // Drafts belong to a commons before they have thread details or individual invitations.
  const thread = isDraft ? null : threadRef;
  const access = useAtomValue(
    thread === null ? NO_THREAD : multiplayerEnvironment.accessAtom(thread.environmentId),
  );
  const guestShare = useThreadGuestShare(thread);
  const now = useNowAfterDeadlines(
    [guestShare, ...(access?.entries ?? [])].flatMap((entry) =>
      entry?.expiresAt ? [Date.parse(entry.expiresAt)] : [],
    ),
  );
  return {
    commons,
    access,
    people:
      thread === null
        ? []
        : threadPeople({ threadId: thread.threadId, commons, access, guestShare, now }),
  };
}

/** Whether anyone but the viewer can read the open thread. A commons counts, even with nobody in it yet. */
export function useIsThreadShared(threadRef: ScopedThreadRef | null): boolean {
  const { commons, people } = useThreadPeople(threadRef);
  return commons !== null || people.length > 0;
}

export function readInviteAddress(environmentId: EnvironmentId): InviteAddress {
  const { hostname, origin, protocol } = window.location;
  const isServedHere = protocol.startsWith("http") && environmentId === readPrimaryEnvironmentId();
  if (isServedHere && !isLocalLoopbackHost(hostname) && !isTailnetHost(hostname)) {
    return { url: origin, isLocalOnly: false };
  }
  return inviteAddress(
    appAtomRegistry.get(shareAddressesAtom(environmentId)),
    isServedHere ? origin : (readEnvironment(environmentId)?.displayUrl ?? origin),
  );
}
