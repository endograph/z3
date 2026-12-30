import { useAtomValue } from "@effect/atom-react";
import {
  createInvitationAtoms,
  createSharedWithYouAtom,
} from "@t3tools/client-runtime/state/thread-sharing";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { environmentThreadShells, multiplayerEnvironment } from "./threads";
import { threadWatches } from "./threadWatches";

const NOT_ENDED = Atom.make(false);

export const invitations = createInvitationAtoms({
  label: "mobile",
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  invitedThreadsAtom: multiplayerEnvironment.invitedThreadsAtom,
});

export const sharedWithYouAtom = createSharedWithYouAtom({
  invitations,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  watchedRowsAtom: threadWatches.rowsAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
});

/** Whether there is nothing to work in or read any more: the owners took back every invitation. */
export const everythingEndedAtom = Atom.make((get) =>
  [...get(invitations.environmentsAtom).keys()].every((id) => get(invitations.accessEndedAtom(id))),
).pipe(Atom.withLabel("mobile-invitations-ended"));

/** Environments where this person has nothing but the threads they were invited to. */
export const useInvitedEnvironments = () => useAtomValue(invitations.environmentsAtom);

/** Drops what belongs to an environment this person has only invitations to. */
export function useOwn<Item extends { readonly environmentId: EnvironmentId }>(
  items: ReadonlyArray<Item>,
): ReadonlyArray<Item> {
  const invited = useInvitedEnvironments();
  return invited.size === 0
    ? items
    : items.filter(({ environmentId }) => !invited.has(environmentId));
}

export const useIsInvited = (environmentId: EnvironmentId | null): boolean =>
  useAtomValue(
    invitations.environmentsAtom,
    (invited) => environmentId !== null && invited.has(environmentId),
  );

export const readIsInvited = (environmentId: EnvironmentId): boolean =>
  appAtomRegistry.get(invitations.environmentsAtom).has(environmentId);

/** Environments this app has access of its own to. */
export const readOwnEnvironmentIds = () => appAtomRegistry.get(invitations.ownEnvironmentIdsAtom);

/** Whether this app has no environment to work in, only threads other people shared. */
export const useHasOnlyInvitations = () => useAtomValue(invitations.hasOnlyInvitationsAtom);

/** Whether the owner took back what this person was invited to here. */
export const useAccessEnded = (environmentId: EnvironmentId) =>
  useAtomValue(invitations.accessEndedAtom(environmentId));

/** Whether this person may no longer open one thread, though others here may still be shared. */
export const useThreadAccessEnded = (threadRef: ScopedThreadRef | null) =>
  useAtomValue(threadRef === null ? NOT_ENDED : invitations.threadAccessEndedAtom(threadRef));
