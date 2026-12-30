import { useAtomValue } from "@effect/atom-react";
import {
  memberThreadOf,
  type MultiplayerState,
  otherMemberOf,
} from "@t3tools/client-runtime/state/multiplayer";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { OlderSettledShelfEnvironment } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Member } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentScope, useEnvironmentScope } from "./session";
import { multiplayerEnvironment } from "./threads";

const NOTHING = Atom.make(null);

export const sharedEnvironmentsAtom = Atom.make((get) => {
  const shared = new Map<EnvironmentId, MultiplayerState>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const state = get(multiplayerEnvironment.stateAtom(environmentId));
    if (state !== null) shared.set(environmentId, state);
  }
  return shared;
}).pipe(Atom.withLabel("web-shared-environments"));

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
  return threads.filter((thread) => {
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
