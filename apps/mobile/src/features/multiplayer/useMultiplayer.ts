import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  conversationThreadId,
  memberThreadOf,
  type MultiplayerState,
  type SharedTimelineEntry,
} from "@t3tools/client-runtime/state/multiplayer";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentThreadShell,
  presentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { MultiplayerAction } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells, multiplayerEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  attentionThreads,
  conversationMatches,
  idleThreadShell,
  type SharedEnvironments,
  threadsOfInterest,
} from "./otherPeople";

const NOTHING = Atom.make(null);
const NO_ENTRIES = Atom.make((): ReadonlyArray<SharedTimelineEntry> => []);

export const sharedEnvironmentsAtom = Atom.make((get): SharedEnvironments => {
  const shared = new Map<EnvironmentId, MultiplayerState>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const state = get(multiplayerEnvironment.stateAtom(environmentId));
    if (state !== null) shared.set(environmentId, state);
  }
  return shared;
}).pipe(Atom.withLabel("mobile-shared-environments"));

/** Whether the thread list shows only conversations this person takes part in. */
export const myThreadsOnlyAtom = Atom.make(true).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-my-threads-only"),
);

const hasShared = (shared: SharedEnvironments) => shared.size > 0;
export const useHasSharedEnvironment = () => useAtomValue(sharedEnvironmentsAtom, hasShared);

/** Null in a personal environment. */
export const useMultiplayer = (environmentId: EnvironmentId | null) =>
  useAtomValue(environmentId === null ? NOTHING : multiplayerEnvironment.stateAtom(environmentId));

/** A search looks through every conversation, so it passes `showEverything`. */
export function useThreadsOfInterest(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  showEverything: boolean,
) {
  const shared = useAtomValue(sharedEnvironmentsAtom);
  const mineOnly = useAtomValue(myThreadsOnlyAtom);
  return showEverything || !mineOnly ? threads : threadsOfInterest(shared, threads);
}

export const useAttentionThreads = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  attentionThreads(useAtomValue(sharedEnvironmentsAtom), threads);

export const useConversationMatches = <
  Match extends { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
>(
  matches: ReadonlyArray<Match>,
) => conversationMatches(useAtomValue(sharedEnvironmentsAtom), matches);

export const useSharedTimeline = (ref: ScopedThreadRef | null) =>
  useAtomValue(ref === null ? NO_ENTRIES : multiplayerEnvironment.timelineAtom(ref));

/** Whether another person's agent works in the thread, so only they control it. */
export const useIsOthersThread = (ref: ScopedThreadRef | null) =>
  useAtomValue(ref === null ? NOTHING : multiplayerEnvironment.otherMemberIdAtom(ref)) !== null;

/** The same for a notification's link, `/threads/<environment>/<thread>`. */
export function isOthersThreadLink(link: string): boolean {
  const [, , environmentId = "", threadId = ""] = link.split("/").map(decodeURIComponent);
  const state = appAtomRegistry.get(sharedEnvironmentsAtom).get(EnvironmentId.make(environmentId));
  return (
    state !== undefined &&
    memberThreadOf(state, ThreadId.make(threadId)).memberId !== state.people.me
  );
}

const idleShells = new WeakMap<EnvironmentThreadShell, EnvironmentThreadShell>();

/** The thread as its screen may control it: another person's reads as idle. */
export function useControllableThread(
  ref: ScopedThreadRef | null,
  thread: EnvironmentThreadShell | null,
): EnvironmentThreadShell | null {
  const others = useIsOthersThread(ref);
  if (!others || thread === null) return thread;
  let idle = idleShells.get(thread);
  if (idle === undefined) {
    idle = presentThreadShell(thread.environmentId, idleThreadShell(thread.source));
    idleShells.set(thread, idle);
  }
  return idle;
}

/**
 * This person's own thread in the conversation, when `ref` names another one. A first message
 * makes it, and it counts once the list has it.
 */
export function useOwnConversationThread(ref: ScopedThreadRef | null): ThreadId | null {
  const state = useMultiplayer(ref?.environmentId ?? null);
  const own = state === null || ref === null ? null : conversationThreadId(state, ref.threadId);
  const other = own === null || own === ref?.threadId ? null : own;
  const listed = useAtomValue(
    ref === null || other === null
      ? NOTHING
      : environmentThreadShells.quietThreadShellAtom({
          environmentId: ref.environmentId,
          threadId: other,
        }),
  );
  return listed === null ? null : other;
}

/** Changes sharing in an environment. The server decides, and says why it refused. */
export function useMultiplayerAction(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const run = useAtomCommand(multiplayerEnvironment.run, { reportFailure: false });
  return async (action: MultiplayerAction) => {
    const result = await run({ environmentId, input: action });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(
      gt`Could not change this conversation`,
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
    );
  };
}
