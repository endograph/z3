import { useAtomValue } from "@effect/atom-react";
import { threadPeople } from "@t3tools/client-runtime/state/thread-access";
import { createCanShareThreadAtom } from "@t3tools/client-runtime/state/thread-sharing";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadGuestShare } from "@t3tools/contracts/guestShare";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Atom from "effect/reactivity/Atom";

import { useNowAfterDeadlines } from "../hooks/useDeadline";
import { readEnvironment, readPrimaryEnvironmentId } from "./environments";
import { reachableMachine } from "./memberLinks";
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

/** Who can open a thread besides the viewer. */
export function useThreadPeople(threadRef: ScopedThreadRef) {
  const { environmentId, threadId } = threadRef;
  const commons = useAtomValue(multiplayerEnvironment.stateAtom(environmentId));
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const guestShare = useThreadGuestShare(threadRef);
  const now = useNowAfterDeadlines(
    [guestShare, ...(access?.entries ?? [])].flatMap((entry) =>
      entry?.expiresAt ? [Date.parse(entry.expiresAt)] : [],
    ),
  );
  return {
    commons,
    access,
    people: threadPeople({ threadId, commons, access, guestShare, now }),
  };
}

/** Where someone else opens this environment, and whether only this computer can. */
export function readInviteAddress(environmentId: EnvironmentId): {
  readonly url: string;
  readonly isLocalOnly: boolean;
} {
  const { hostname, origin, protocol } = window.location;
  const isServedHere = protocol.startsWith("http") && environmentId === readPrimaryEnvironmentId();
  if (isServedHere && !isLocalLoopbackHost(hostname)) return { url: origin, isLocalOnly: false };
  const urls = reachableMachine(environmentId)?.urls ?? [];
  const url = urls.find((candidate) => candidate.startsWith("https:")) ?? urls[0];
  return url === undefined
    ? {
        url: isServedHere ? origin : (readEnvironment(environmentId)?.displayUrl ?? origin),
        isLocalOnly: true,
      }
    : { url, isLocalOnly: false };
}
