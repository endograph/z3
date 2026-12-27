import { useAtomValue } from "@effect/atom-react";
import {
  conversationThreadId,
  hasJoined,
  memberOf,
  memberThreadOf,
  type MultiplayerState,
  type SharedTimelineEntry,
} from "@t3tools/client-runtime/state/multiplayer";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Member } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { multiplayerEnvironment } from "./threads";

const NOTHING = Atom.make(null);
const NO_ENTRIES_ATOM = Atom.make((): ReadonlyArray<SharedTimelineEntry> => []);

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

/** Whether the thread list shows only conversations this person takes part in. */
export const myThreadsOnlyAtom = Atom.make(true).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-my-threads-only"),
);

export const useHasSharedEnvironment = () =>
  useAtomValue(sharedEnvironmentsAtom, (shared) => shared.size > 0);

/** Shared environments this person runs, by id. */
export const useManagedEnvironments = () => useAtomValue(managedEnvironmentIdsAtom);

/** Null in a personal environment. */
export const useMultiplayer = (environmentId: EnvironmentId | null) =>
  useAtomValue(environmentId === null ? NOTHING : multiplayerEnvironment.stateAtom(environmentId));

/** Drops conversations this person has not joined, while the list is set to their own. */
export function useThreadsOfInterest<
  Thread extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(threads: ReadonlyArray<Thread>, showEverything: boolean): ReadonlyArray<Thread> {
  const shared = useAtomValue(sharedEnvironmentsAtom);
  const mineOnly = useAtomValue(myThreadsOnlyAtom);
  if (showEverything || !mineOnly || shared.size === 0) return threads;
  return threads.filter((thread) => {
    const state = shared.get(thread.environmentId);
    return state === undefined || hasJoined(state, thread.id, state.people.me);
  });
}

/** Rewrites hits in linked threads to the one this person opens, once per conversation. */
export function useConversationMatches<
  Match extends { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
>(matches: ReadonlyArray<Match>): ReadonlyArray<Match> {
  const shared = useAtomValue(sharedEnvironmentsAtom);
  if (shared.size === 0) return matches;
  const seen = new Set<string>();
  return matches.flatMap((match) => {
    const state = shared.get(match.environmentId);
    const threadId =
      state === undefined ? match.threadId : conversationThreadId(state, match.threadId);
    const key = `${match.environmentId} ${threadId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [threadId === match.threadId ? match : { ...match, threadId }];
  });
}

/** The thread this person has the conversation in, when a link names somebody else's. */
export function useOwnConversationThread(threadRef: ScopedThreadRef | null): ThreadId | null {
  const state = useMultiplayer(threadRef?.environmentId ?? null);
  if (state === null || threadRef === null) return null;
  const threadId = conversationThreadId(state, threadRef.threadId);
  return threadId === threadRef.threadId ? null : threadId;
}

/** Whose thread this is, when it is not this person's own. */
export function useOtherPersonsThread(threadRef: ScopedThreadRef | null): Member | null {
  const state = useMultiplayer(threadRef?.environmentId ?? null);
  if (state === null || threadRef === null) return null;
  const { memberId } = memberThreadOf(state, threadRef.threadId);
  return memberId === state.people.me ? null : (memberOf(state, memberId) ?? null);
}

export const useSharedTimeline = (threadRef: ScopedThreadRef | null) =>
  useAtomValue(
    threadRef === null ? NO_ENTRIES_ATOM : multiplayerEnvironment.timelineAtom(threadRef),
  );
