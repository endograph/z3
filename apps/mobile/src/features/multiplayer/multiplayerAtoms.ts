import { createThreadFollowAtoms } from "@t3tools/client-runtime/state/follows";
import {
  createMultiplayerAtoms,
  type MultiplayerState,
} from "@t3tools/client-runtime/state/multiplayer";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { serverEnvironment } from "../../state/server";
import { multiplayerMemory } from "./multiplayerMemory";
import { quietInvited, quietOtherPeople, readOnlyThreadState, threadMemberId } from "./otherPeople";

type ThreadStateAtom<E> = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;

const keyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
  JSON.stringify([environmentId, threadId]);
const refOf = (key: string): ScopedThreadRef => {
  const [environmentId, threadId] = JSON.parse(key) as [string, string];
  return { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) };
};

/** Who shares each environment, asked only of servers that say they can share. */
export function createMobileMultiplayer<E>(threadStateAtom: ThreadStateAtom<E>) {
  const server = createMultiplayerAtoms(connectionAtomRuntime, multiplayerMemory);
  /** Until the server says what it can do, what this phone remembers of it counts. */
  const whereSupported = <A>(atom: (environmentId: EnvironmentId) => Atom.Atom<A | null>) =>
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get): A | null => {
        const config = get(serverEnvironment.configValueAtom(environmentId));
        return config === null || config.environment.capabilities.multiplayer === true
          ? get(atom(environmentId))
          : null;
      }).pipe(Atom.withLabel(`mobile-multiplayer:${environmentId}`)),
    );
  const stateAtom = whereSupported<MultiplayerState>(server.stateAtom);
  const invitedThreadsAtom = whereSupported(server.invitedThreadsAtom);
  const follows = createThreadFollowAtoms(connectionAtomRuntime, {
    isSupportedAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make(
        (get) =>
          get(invitedThreadsAtom(environmentId)) === null &&
          get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
            .threadFollows === true,
      ),
    ),
    threadStateAtom,
    multiplayerAtom: stateAtom,
  });
  const readableThreadStates = Atom.family((key: string) => {
    const { environmentId, threadId } = refOf(key);
    return Atom.make((get) => {
      const thread = get(threadStateAtom(environmentId, threadId));
      const state = get(stateAtom(environmentId));
      return state === null
        ? thread
        : AsyncResult.map(thread, (value) => readOnlyThreadState(state, value));
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`mobile-readable-thread:${key}`));
  });
  /** Whose thread it is when it is not this person's, and null when it is. */
  const otherMemberIds = Atom.family((key: string) => {
    const { environmentId, threadId } = refOf(key);
    return Atom.make((get): MemberId | null => {
      const state = get(stateAtom(environmentId));
      if (state === null) return null;
      let memberId = state.threads.get(threadId)?.memberId;
      if (memberId === undefined) {
        // Only its own record says that a thread is a subagent of someone's.
        const thread = Option.flatMap(
          AsyncResult.value(get(threadStateAtom(environmentId, threadId))),
          (value) => value.data,
        );
        memberId = Option.match(thread, {
          onNone: () => OWNER_MEMBER_ID,
          onSome: (projection) => threadMemberId(state, projection.thread),
        });
      }
      return memberId === state.people.me ? null : memberId;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`mobile-thread-other-member:${key}`));
  });
  const timelines = Atom.family((key: string) => {
    const ref = refOf(key);
    return Atom.make((get) => {
      const followed = get(follows.timelineAtom(ref));
      // Another person's own feed reads as empty here, so what was said in it joins the rest.
      if (get(otherMemberIds(key)) === null) return followed;
      return [...get(follows.entriesAtom(ref)), ...followed].sort((left, right) =>
        left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
      );
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`mobile-shared-timeline:${key}`));
  });

  return {
    stateAtom,
    follows,
    /** A thread as this person's screens may use it; see `readOnlyThreadState`. */
    threadStateAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
      readableThreadStates(keyOf(environmentId, threadId)),
    otherMemberIdAtom: (ref: ScopedThreadRef) =>
      otherMemberIds(keyOf(ref.environmentId, ref.threadId)),
    /** What was said in the threads this one follows, and in it when it is someone else's. */
    timelineAtom: (ref: ScopedThreadRef) => timelines(keyOf(ref.environmentId, ref.threadId)),
    /** `snapshotAtom` with other people's requests left out; see `quietOtherPeople`. */
    quietSnapshotAtom: (
      snapshotAtom: (
        environmentId: EnvironmentId,
      ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
    ) =>
      Atom.family((environmentId: EnvironmentId) =>
        Atom.make((get) => {
          const snapshot = get(snapshotAtom(environmentId));
          if (snapshot === null) return null;
          if (get(invitedThreadsAtom(environmentId)) !== null) return quietInvited(snapshot);
          const state = get(stateAtom(environmentId));
          return state === null ? snapshot : quietOtherPeople(state, snapshot);
        }).pipe(Atom.withLabel(`mobile-quiet-snapshot:${environmentId}`)),
      ),
    peopleAtom: server.peopleAtom,
    accessAtom: whereSupported(server.accessAtom),
    invitedThreadsAtom,
    watchSync: server.watchSync,
    run: server.run,
  };
}
