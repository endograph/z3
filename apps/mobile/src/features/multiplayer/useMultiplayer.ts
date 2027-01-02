import { workspaceRows, type ThreadFilter } from "@t3tools/client-runtime/state/thread-workspaces";
import { botsEnabledAtom } from "../../state/botsAndTide";
import { threadWatches } from "../../state/threadWatches";
import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  createJoinedThreadAtom,
  type SharedTimelineEntry,
} from "@t3tools/client-runtime/state/follows";
import {
  memberOf,
  memberThreadOf,
  type MultiplayerState,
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
import type {
  Member,
  MultiplayerAction,
  MultiplayerActionResult,
} from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import {
  environmentThreadShells,
  multiplayerEnvironment,
  takenOverBotsAtom,
} from "../../state/threads";
import { invitations, useIsInvited, useOwn } from "../../state/invitations";
import { useAtomCommand } from "../../state/use-atom-command";
import { idleThreadShell, myThreads, type SharedEnvironments } from "./otherPeople";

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

const hasShared = (shared: SharedEnvironments) => shared.size > 0;
export const useHasSharedEnvironment = () => useAtomValue(sharedEnvironmentsAtom, hasShared);

/** Null in a personal environment. */
export const useMultiplayer = (environmentId: EnvironmentId | null) =>
  useAtomValue(environmentId === null ? NOTHING : multiplayerEnvironment.stateAtom(environmentId));

/** Whether people sign in to this commons at the service its owner chose. */
export const useOwnSignIn = (environmentId: EnvironmentId) =>
  useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.ownSignIn === true,
  );

const NO_BOTS: readonly EnvironmentThreadShell[] = [];
const NO_BOTS_ATOM = Atom.make(NO_BOTS);

export function useThreadsOfInterest(
  threads: readonly EnvironmentThreadShell[],
  filter: ThreadFilter,
) {
  const botsEnabled = useAtomValue(botsEnabledAtom);
  const rows = workspaceRows(
    filter,
    useOwn(threads),
    useAtomValue(sharedEnvironmentsAtom),
    useAtomValue(threadWatches.rowsAtom),
    useOwn(useAtomValue(botsEnabled ? takenOverBotsAtom : NO_BOTS_ATOM)),
  );
  // With no candidates every list keeps its bots among the other threads.
  return botsEnabled ? rows : { ...rows, botCandidates: NO_BOTS };
}

/** Only this person's own agents wait on them. */
export const useMyThreads = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  myThreads(useAtomValue(sharedEnvironmentsAtom), useOwn(threads));

export const useSharedTimeline = (ref: ScopedThreadRef | null) =>
  useAtomValue(ref === null ? NO_ENTRIES : multiplayerEnvironment.timelineAtom(ref));

/** Whose thread it is, when it is not this person's own. Only they control it. */
export function useOtherPersonsThread(ref: ScopedThreadRef | null): Member | null {
  const state = useMultiplayer(ref?.environmentId ?? null);
  const id = useAtomValue(ref === null ? NOTHING : multiplayerEnvironment.otherMemberIdAtom(ref));
  return state === null || id === null ? null : (memberOf(state, id) ?? null);
}

export function useIsSomeoneElses(ref: ScopedThreadRef | null): boolean {
  const isInvited = useIsInvited(ref?.environmentId ?? null);
  return useOtherPersonsThread(ref) !== null || isInvited;
}

/** The same for a notification's link, `/threads/<environment>/<thread>`. */
export function isOthersThreadLink(link: string): boolean {
  const [, , environmentId = "", threadId = ""] = link.split("/").map(decodeURIComponent);
  const id = EnvironmentId.make(environmentId);
  if (appAtomRegistry.get(invitations.environmentsAtom).has(id)) return true;
  const state = appAtomRegistry.get(sharedEnvironmentsAtom).get(id);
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
  const others = useOtherPersonsThread(ref) !== null;
  if (!others || thread === null) return thread;
  let idle = idleShells.get(thread);
  if (idle === undefined) {
    idle = presentThreadShell(thread.environmentId, idleThreadShell(thread.source));
    idleShells.set(thread, idle);
  }
  return idle;
}

const joinedThreadAtom = createJoinedThreadAtom({
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  graphAtom: multiplayerEnvironment.follows.graphAtom,
  threadShellAtom: environmentThreadShells.quietThreadShellAtom,
});

/** This person's thread beside someone else's, once they joined it. */
export const useJoinedThread = (ref: ScopedThreadRef | null) =>
  useAtomValue(ref === null ? NOTHING : joinedThreadAtom(ref));

/** Runs a sharing action and tells the person when the server refuses it, or `onRefused` instead. */
export function useMultiplayerAction(
  environmentId: EnvironmentId,
  onRefused?: (reason: string) => void,
) {
  const gt = useGT();
  const m = useMessages();
  const run = useAtomCommand(multiplayerEnvironment.run, { reportFailure: false });
  return async (input: MultiplayerAction): Promise<MultiplayerActionResult | null> => {
    const result = await run({ environmentId, input });
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const reason = errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`;
      if (onRefused) onRefused(reason);
      else Dialog.alert(gt`That did not work`, reason);
    }
    return null;
  };
}
