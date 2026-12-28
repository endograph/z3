import { useAtomValue } from "@effect/atom-react";
import {
  memberThreadOf,
  type MultiplayerState,
  otherMemberOf,
} from "@t3tools/client-runtime/state/multiplayer";
import { AVAILABLE_CONNECTION_STATE } from "@t3tools/client-runtime/connection";
import { hasAccessEnded } from "@t3tools/client-runtime/state/thread-access";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { OlderSettledShelfEnvironment } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Member } from "@t3tools/contracts/multiplayer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironments } from "./environments";
import { readEnvironmentScope, useEnvironmentScope } from "./session";
import { multiplayerEnvironment } from "./threads";

const NOTHING = Atom.make(null);

const sharedEnvironmentsAtom = Atom.make((get) => {
  const shared = new Map<EnvironmentId, MultiplayerState>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const state = get(multiplayerEnvironment.stateAtom(environmentId));
    if (state !== null) shared.set(environmentId, state);
  }
  return shared;
}).pipe(Atom.withLabel("web-shared-environments"));

const NO_INVITATIONS: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadId>> = new Map();

/** Environments where this person has nothing but the threads they were invited to. */
export const invitedEnvironmentsAtom = Atom.make((get) => {
  const invited = new Map<EnvironmentId, ReadonlyArray<ThreadId>>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const threadIds = get(multiplayerEnvironment.invitedThreadsAtom(environmentId));
    if (threadIds !== null) invited.set(environmentId, threadIds);
  }
  return invited.size === 0 ? NO_INVITATIONS : invited;
}).pipe(Atom.withLabel("web-invited-environments"));

export const useInvitedEnvironments = () => useAtomValue(invitedEnvironmentsAtom);

export const useIsInvited = (environmentId: EnvironmentId | null): boolean =>
  useAtomValue(
    invitedEnvironmentsAtom,
    (invited) => environmentId !== null && invited.has(environmentId),
  );

export const readIsInvited = (environmentId: EnvironmentId): boolean =>
  appAtomRegistry.get(invitedEnvironmentsAtom).has(environmentId);

/** Environments this app has access of its own to. */
export const readOwnEnvironmentIds = (): ReadonlyArray<EnvironmentId> =>
  [...enabledEnvironmentIds(appAtomRegistry.get(environmentCatalog.catalogValueAtom))].filter(
    (environmentId) => !readIsInvited(environmentId),
  );

/** `useEnvironments` without those this person has only invitations to. */
export function useOwnEnvironments() {
  const { environments, ...rest } = useEnvironments();
  const invited = useInvitedEnvironments();
  return {
    ...rest,
    environments:
      invited.size === 0
        ? environments
        : environments.filter(({ environmentId }) => !invited.has(environmentId)),
  };
}

const hasOnlyInvitationsAtom = Atom.make((get) => {
  const invited = get(invitedEnvironmentsAtom);
  return (
    invited.size > 0 &&
    [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].every((id) =>
      invited.has(id),
    )
  );
});

/** Whether this app has no environment to work in, only threads other people shared. */
export const useHasOnlyInvitations = () => useAtomValue(hasOnlyInvitationsAtom);

export const accessEndedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    hasAccessEnded(
      get(multiplayerEnvironment.invitedThreadsAtom(environmentId)),
      AsyncResult.getOrElse(
        get(environmentCatalog.stateAtom(environmentId)),
        () => AVAILABLE_CONNECTION_STATE,
      ),
    ),
  ).pipe(Atom.withLabel(`web-access-ended:${environmentId}`)),
);

/** Whether the owner took back what this person was invited to here. */
export const useAccessEnded = (environmentId: EnvironmentId) =>
  useAtomValue(accessEndedAtom(environmentId));

/** Whether this person may no longer open one thread, though others here may still be shared. */
export function useThreadAccessEnded({ environmentId, threadId }: ScopedThreadRef): boolean {
  const environmentEnded = useAccessEnded(environmentId);
  const threadIds = useInvitedEnvironments().get(environmentId);
  return environmentEnded || (threadIds !== undefined && !threadIds.includes(threadId));
}

/** Environments several people work in, by id. */
export const useSharedEnvironmentIds = (): Pick<ReadonlySet<EnvironmentId>, "has" | "size"> =>
  useAtomValue(sharedEnvironmentsAtom);

/** Whether any of these environments has settled threads, of anyone, that this app has not loaded. */
export const holdsOlderSettled = (
  environments: ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>,
  within: Pick<ReadonlySet<EnvironmentId>, "has">,
) =>
  [...environments].some(
    ([environmentId, { older, pages }]) =>
      within.has(environmentId) &&
      older !== null &&
      older.counts.size > 0 &&
      pages.frontier !== null,
  );

/** Null in a personal environment. */
export const useMultiplayer = (environmentId: EnvironmentId | null) =>
  useAtomValue(environmentId === null ? NOTHING : multiplayerEnvironment.stateAtom(environmentId));

const isMine = (state: MultiplayerState, threadId: ThreadId) =>
  memberThreadOf(state, threadId).memberId === state.people.me;

/** Drops other people's threads. Their environment's page lists those, or "Shared with you". */
export function useMyThreads<
  Thread extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(threads: ReadonlyArray<Thread>): ReadonlyArray<Thread> {
  const shared = useAtomValue(sharedEnvironmentsAtom);
  const invited = useInvitedEnvironments();
  if (shared.size === 0 && invited.size === 0) return threads;
  return threads.filter((thread) => {
    if (invited.has(thread.environmentId)) return false;
    const state = shared.get(thread.environmentId);
    return state === undefined || isMine(state, thread.id);
  });
}

/** Whose thread this is, when it is not this person's own. */
export function useOtherPersonsThread(threadRef: ScopedThreadRef | null): Member | null {
  const state = useMultiplayer(threadRef?.environmentId ?? null);
  return threadRef === null ? null : (otherMemberOf(state, threadRef.threadId) ?? null);
}

export function useIsSomeoneElses(threadRef: ScopedThreadRef | null): boolean {
  const isInvited = useIsInvited(threadRef?.environmentId ?? null);
  return useOtherPersonsThread(threadRef) !== null || isInvited;
}

export function readIsSomeoneElses({ environmentId, threadId }: ScopedThreadRef): boolean {
  if (readIsInvited(environmentId)) return true;
  const state = appAtomRegistry.get(multiplayerEnvironment.stateAtom(environmentId));
  return state !== null && !isMine(state, threadId);
}

/** The connection may change threads, and this one is this person's own. */
export function useCanOperateThread(threadRef: ScopedThreadRef): boolean {
  const permitted = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  return !useIsSomeoneElses(threadRef) && permitted;
}

export const readCanOperateThread = (threadRef: ScopedThreadRef): boolean =>
  readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) &&
  !readIsSomeoneElses(threadRef);
