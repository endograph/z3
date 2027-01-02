import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createFollowReachAtoms,
  createJoinedThreadAtom,
  followNeedsAcceptance,
  type FollowDirection,
  type SharedTimelineEntry,
} from "@t3tools/client-runtime/state/follows";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadFollowLimits, ThreadFollowSetInput } from "@t3tools/contracts/threadFollows";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";

import { createThreadDialog } from "../components/chat/threadOverlayRetention";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "./presentation";
import { offersLinkedEnvironmentsAtom, peerLinkEnvironment } from "./peerLinks";
import { environmentThreadShells, multiplayerEnvironment, threadFollows } from "./threads";
import { useAtomCommand } from "./use-atom-command";

const NO_ENTRIES = Atom.make((): ReadonlyArray<SharedTimelineEntry> => []);

const reach = createFollowReachAtoms({
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  graphAtom: threadFollows.graphAtom,
  linksAtom: Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      get(offersLinkedEnvironmentsAtom(environmentId))
        ? Option.match(
            AsyncResult.value(get(peerLinkEnvironment.names({ environmentId, input: {} }))),
            {
              onNone: () => [],
              onSome: ({ links }) => links.map((link) => link.environmentId),
            },
          )
        : [],
    ),
  ),
});

/** A thread can follow others, or be followed from another environment that this app knows. */
export const readCanFollow = ({ environmentId }: ScopedThreadRef) =>
  appAtomRegistry.get(threadFollows.graphAtom(environmentId)) !== null ||
  appAtomRegistry
    .get(environmentSummaries.connectedEnvironmentIdsAtom)
    .some((id) => appAtomRegistry.get(threadFollows.graphAtom(id))?.acts === true);

/** What a thread follows and what follows it; null where threads cannot follow each other. */
export const useThreadFollows = (threadRef: ScopedThreadRef) =>
  useAtomValue(reach.rowsAtom(threadRef));

export const useFollowBudget = (ref: ScopedThreadRef | null, open: boolean) =>
  useAtomValue(threadFollows.budgetAtom(ref, open ? "details" : "indicator"));

/** Whether an environment's follows can start work by themselves. */
export const useFollowsAct = (environmentId: EnvironmentId) =>
  useAtomValue(threadFollows.graphAtom(environmentId))?.acts === true;

/** Where the other end of a new follow can be. */
export const useFollowEnvironments = (threadRef: ScopedThreadRef, direction: FollowDirection) =>
  useAtomValue(reach.environmentsAtom(threadRef, direction));

export const readFollowNeedsAcceptance = (source: EnvironmentId, follower: EnvironmentId) =>
  source !== follower &&
  followNeedsAcceptance(
    appAtomRegistry.get(multiplayerEnvironment.stateAtom(source)),
    appAtomRegistry.get(multiplayerEnvironment.stateAtom(follower)),
    appAtomRegistry.get(multiplayerEnvironment.invitedThreadsAtom(source)) !== null,
  );

export const useFollowedTimeline = (threadRef: ScopedThreadRef | null) =>
  useAtomValue(threadRef === null ? NO_ENTRIES : threadFollows.timelineAtom(threadRef));

const joinedThreadAtom = createJoinedThreadAtom({
  multiplayerAtom: multiplayerEnvironment.stateAtom,
  graphAtom: threadFollows.graphAtom,
  threadShellAtom: environmentThreadShells.threadShellAtom,
});

/** This person's thread beside someone else's, once they joined it. */
export const useJoinedThread = (threadRef: ScopedThreadRef) =>
  useAtomValue(joinedThreadAtom(threadRef));

/** Changes follows of threads in an environment and says why when the server refuses. */
export function useFollowCommands(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const set = useAtomCommand(threadFollows.set, { reportFailure: false });
  const setLimits = useAtomCommand(threadFollows.setLimits, { reportFailure: false });
  const succeeded = (result: Awaited<ReturnType<typeof set>>, title: string): boolean => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m),
        }),
      );
    }
    return false;
  };
  return {
    set: async (input: ThreadFollowSetInput) =>
      succeeded(
        await set({ environmentId, input }),
        input.following ? gt`Could not follow the thread` : gt`Could not unfollow the thread`,
      ),
    setLimits: async (threadId: ScopedThreadRef["threadId"], limits: ThreadFollowLimits) =>
      succeeded(
        await setLimits({ environmentId, input: { threadId, limits } }),
        gt`Could not change the budget`,
      ),
  };
}

export const followThreadDialog = createThreadDialog("thread-follows:dialog-thread");

export const neighborhoodAtom = reach.neighborhoodAtom;
export const hasConnectionsAtom = reach.hasConnectionsAtom;
export const connectionsDialog = createThreadDialog("thread-connections");
