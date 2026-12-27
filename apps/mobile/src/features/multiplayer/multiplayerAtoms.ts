import {
  createMultiplayerAtoms,
  type MultiplayerState,
  type SharedTimelineEntry,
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
import { quietOtherPeople, readOnlyThreadState, threadMemberId } from "./otherPeople";

type ThreadStateAtom<E> = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;

const NO_ENTRIES: ReadonlyArray<SharedTimelineEntry> = [];
const NO_DUPLICATES: ReadonlySet<ThreadId> = new Set();

const keyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
  JSON.stringify([environmentId, threadId]);
const refOf = (key: string): ScopedThreadRef => {
  const [environmentId, threadId] = JSON.parse(key) as [string, string];
  return { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) };
};

/** Who shares each environment, asked only of servers that say they can share. */
export function createMobileMultiplayer<E>(threadStateAtom: ThreadStateAtom<E>) {
  const server = createMultiplayerAtoms(connectionAtomRuntime, threadStateAtom);
  const stateAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): MultiplayerState | null =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .multiplayer === true
        ? get(server.stateAtom(environmentId))
        : null,
    ).pipe(Atom.withLabel(`mobile-multiplayer:${environmentId}`)),
  );
  const duplicatesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      get(stateAtom(environmentId)) === null
        ? NO_DUPLICATES
        : get(server.duplicatesAtom(environmentId)),
    ).pipe(Atom.withLabel(`mobile-multiplayer-duplicates:${environmentId}`)),
  );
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
      const state = get(stateAtom(ref.environmentId));
      if (state === null) return NO_ENTRIES;
      // Without a record the shared timeline would read this person's own subagent as the owner's.
      if (!state.threads.has(ref.threadId) && get(otherMemberIds(key)) === null) return NO_ENTRIES;
      return get(server.timelineAtom(ref));
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`mobile-shared-timeline:${key}`));
  });

  return {
    stateAtom,
    duplicatesAtom,
    /** A thread as this person's screens may use it; see `readOnlyThreadState`. */
    threadStateAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
      readableThreadStates(keyOf(environmentId, threadId)),
    otherMemberIdAtom: (ref: ScopedThreadRef) =>
      otherMemberIds(keyOf(ref.environmentId, ref.threadId)),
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
          const state = get(stateAtom(environmentId));
          return snapshot === null || state === null ? snapshot : quietOtherPeople(state, snapshot);
        }).pipe(Atom.withLabel(`mobile-quiet-snapshot:${environmentId}`)),
      ),
    run: server.run,
  };
}
