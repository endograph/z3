import { useAtomValue } from "@effect/atom-react";
import {
  memberThreadOf,
  type MultiplayerState,
  otherMemberOf,
} from "@t3tools/client-runtime/state/multiplayer";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Member } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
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

const managedEnvironmentIdsAtom = Atom.make((get) =>
  [...get(sharedEnvironmentsAtom)].flatMap(([environmentId, { people }]) =>
    people.canManage ? [environmentId] : [],
  ),
).pipe(Atom.withLabel("web-managed-environments"));

/**
 * The invitation a card made, by the card. Its link is a credential, so it stays in this app's
 * memory: no thread, server or other device has it, and a reload forgets it.
 */
export const cardInvitationAtom = Atom.family((card: TurnItemId) =>
  Atom.make<{
    readonly url: string;
    readonly inviteId: string | undefined;
  } | null>(null).pipe(Atom.keepAlive, Atom.withLabel(`web-card-invitation:${card}`)),
);

/** The machine that answered at a card's address, with which only that card may try again. */
export const cardMachineAtom = Atom.family((card: TurnItemId) =>
  Atom.make<EnvironmentId | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-card-machine:${card}`),
  ),
);

/** Environments several people work in, by id. */
export const useSharedEnvironmentIds = (): Pick<ReadonlySet<EnvironmentId>, "has" | "size"> =>
  useAtomValue(sharedEnvironmentsAtom);

/** Shared environments this person runs, by id. */
export const useManagedEnvironments = () => useAtomValue(managedEnvironmentIdsAtom);

/** Null in a personal environment. */
export const useMultiplayer = (environmentId: EnvironmentId | null) =>
  useAtomValue(environmentId === null ? NOTHING : multiplayerEnvironment.stateAtom(environmentId));

const isMine = (state: MultiplayerState, threadId: ThreadId) =>
  memberThreadOf(state, threadId).memberId === state.people.me;

/** Drops other people's threads. Their environment's page lists those. */
export function useMyThreads<
  Thread extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(threads: ReadonlyArray<Thread>): ReadonlyArray<Thread> {
  const shared = useAtomValue(sharedEnvironmentsAtom);
  if (shared.size === 0) return threads;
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

export function readIsSomeoneElses({ environmentId, threadId }: ScopedThreadRef): boolean {
  const state = appAtomRegistry.get(multiplayerEnvironment.stateAtom(environmentId));
  return state !== null && !isMine(state, threadId);
}

/** The connection may change threads, and this one is this person's own. */
export function useCanOperateThread(threadRef: ScopedThreadRef): boolean {
  const permitted = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  return useOtherPersonsThread(threadRef) === null && permitted;
}

export const readCanOperateThread = (threadRef: ScopedThreadRef): boolean =>
  readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) &&
  !readIsSomeoneElses(threadRef);
