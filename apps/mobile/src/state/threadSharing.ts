import { useAtomValue } from "@effect/atom-react";
import { connectionCatalogDisplayUrl } from "@t3tools/client-runtime/connection";
import { threadPeople } from "@t3tools/client-runtime/state/thread-access";
import {
  createCanShareThreadAtom,
  createMarkedSharedAtom,
  inviteAddress,
  type InviteAddress,
} from "@t3tools/client-runtime/state/thread-sharing";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { useThreadGuestShare } from "../features/threads/ThreadGuestShare";
import { useNowMinuteMs } from "../lib/clock";
import { appAtomRegistry } from "./atom-registry";
import { shareAddressesAtom } from "./copyLinks";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { multiplayerEnvironment } from "./threads";

const NOTHING = Atom.make(null);

export const canShareThreadAtom = createCanShareThreadAtom({
  multiplayer: multiplayerEnvironment,
  configAtom: serverEnvironment.configValueAtom,
  guestSharePermissionAtom: serverEnvironment.createGuestShare.permissionAtom,
});

const NOT_MARKED = Atom.make(false);
const markedSharedAtom = createMarkedSharedAtom({ multiplayer: multiplayerEnvironment });

/** Whether a thread list marks the thread as shared. Cheap enough for every row. */
export const useIsMarkedShared = (threadRef: ScopedThreadRef | null): boolean =>
  useAtomValue(threadRef === null ? NOT_MARKED : markedSharedAtom(threadRef));

/** Who can open a thread besides the viewer. */
export function useThreadPeople(threadRef: ScopedThreadRef | null, isDraft = false) {
  const environmentId = threadRef?.environmentId;
  const commons = useAtomValue(
    environmentId === undefined ? NOTHING : multiplayerEnvironment.stateAtom(environmentId),
  );
  const access = useAtomValue(
    isDraft || environmentId === undefined
      ? NOTHING
      : multiplayerEnvironment.accessAtom(environmentId),
  );
  const guestShare = useThreadGuestShare(isDraft ? null : threadRef);
  const now = useNowMinuteMs(
    guestShare !== null || (access?.entries.some(({ expiresAt }) => expiresAt !== null) ?? false),
  );
  return {
    commons,
    access,
    people:
      isDraft || threadRef === null
        ? []
        : threadPeople({ threadId: threadRef.threadId, commons, access, guestShare, now }),
  };
}

export function readInviteAddress(environmentId: EnvironmentId): InviteAddress {
  const presentation = appAtomRegistry.get(
    environmentPresentations.presentationAtom(environmentId),
  );
  return inviteAddress(
    appAtomRegistry.get(shareAddressesAtom(environmentId)),
    (presentation && connectionCatalogDisplayUrl(presentation.entry)) ?? "https://localhost",
  );
}
