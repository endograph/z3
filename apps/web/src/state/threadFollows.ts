import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createJoinedThreadAtom,
  type FollowGraph,
  followersOf,
  type SharedTimelineEntry,
  sourcesOf,
} from "@t3tools/client-runtime/state/follows";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadFollow } from "@t3tools/contracts/threadFollows";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";

import { createThreadDialog } from "../components/chat/threadOverlayRetention";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells, multiplayerEnvironment, threadFollows } from "./threads";
import { useAtomCommand } from "./use-atom-command";

const NOTHING = Atom.make(null);
const NO_ENTRIES = Atom.make((): ReadonlyArray<SharedTimelineEntry> => []);

/** Null while loading and where threads cannot follow each other. */
const useFollowGraph = (threadRef: ScopedThreadRef | null): FollowGraph | null =>
  useAtomValue(threadRef === null ? NOTHING : threadFollows.graphAtom(threadRef.environmentId));

export const readCanFollow = ({ environmentId }: ScopedThreadRef) =>
  appAtomRegistry.get(threadFollows.graphAtom(environmentId)) !== null;

/** What a thread follows and what follows it; null where threads cannot follow each other. */
export function useThreadFollows(threadRef: ScopedThreadRef) {
  const graph = useFollowGraph(threadRef);
  return (
    graph && {
      sources: sourcesOf(graph, threadRef.threadId),
      followers: followersOf(graph, threadRef.threadId),
    }
  );
}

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

/** Starts or ends a follow and says why when the server refuses. */
export function useSetFollow(environmentId: ScopedThreadRef["environmentId"]) {
  const gt = useGT();
  const m = useMessages();
  const set = useAtomCommand(threadFollows.set, { reportFailure: false });
  return async (follow: ThreadFollow, following: boolean): Promise<boolean> => {
    const result = await set({ environmentId, input: { ...follow, following } });
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: following ? gt`Could not follow the thread` : gt`Could not unfollow the thread`,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m),
        }),
      );
    }
    return false;
  };
}

export const followThreadDialog = createThreadDialog("thread-follows:dialog-thread");
