import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Member } from "@t3tools/contracts/multiplayer";
import {
  latestResultCompletedAt,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "../connection/model.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentShellStatus } from "./environmentShells.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  conversationThreadId,
  hasJoined,
  memberThreadOf,
  type MultiplayerState,
  participantsOf,
} from "./multiplayer.ts";
import {
  type createEnvironmentThreadShellAtoms,
  isShownUnderParent,
  movedThreadCopyKeys,
  quietThreadShellList,
} from "./threadShell.ts";
import { resolveThreadListStatus, type ThreadListStatus } from "./threadStatus.ts";

/** How far a list from this environment can be trusted, and whether it takes changes. */
export type EnvironmentAvailability = "online" | "syncing" | "connecting" | "offline";

/** About ten seconds, which a server that only restarts does not need. */
const FAILURES_UNTIL_OFFLINE = 3;

export function environmentAvailability(
  phase: EnvironmentConnectionPhase | undefined,
  shellStatus: EnvironmentShellStatus,
  {
    attempt,
    lastFailure,
    stage,
  }: Pick<SupervisorConnectionState, "attempt" | "lastFailure" | "stage">,
): EnvironmentAvailability {
  switch (phase) {
    case "connected":
      return shellStatus === "live" ? "online" : "syncing";
    case "connecting":
    case "reconnecting":
      if (stage === "synchronizing") return "syncing";
      // The connection never stops trying, so a machine that is off would seem about to return.
      return attempt > FAILURES_UNTIL_OFFLINE && lastFailure?.reason !== "approval-pending"
        ? "offline"
        : "connecting";
    default:
      return "offline";
  }
}

type ThreadShells = ReadonlyArray<OrchestrationV2ThreadShell>;

const later = <A extends { readonly epochMilliseconds: number }>(
  left: A | null | undefined,
  right: A | null | undefined,
): A | undefined =>
  left == null || (right != null && right.epochMilliseconds > left.epochMilliseconds)
    ? (right ?? undefined)
    : left;

/** When this thread's person or agent last said something. A stopped agent said nothing new. */
const spokeAt = (thread: OrchestrationV2ThreadShell): DateTime.Utc | undefined =>
  later(
    thread.latestUserAuthoredMessageAt ?? thread.latestUserMessageAt,
    thread.status === "interrupted" || thread.status === "cancelled"
      ? null
      : latestResultCompletedAt(thread),
  );

const unmarked = (threads: ThreadShells) => threads;

/**
 * Marks each of this person's threads with when others last spoke in its conversation, so the
 * unread state every list already has covers the whole conversation.
 */
export function createConversationActivityAtom(
  stateAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>,
) {
  const copies = new WeakMap<
    OrchestrationV2ThreadShell,
    OrchestrationV2ThreadShell & { readonly conversationActivityAt: DateTime.Utc }
  >();
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const state = get(stateAtom(environmentId));
      const others = new Map<ThreadId, ReadonlyArray<ThreadId>>();
      for (const linked of state?.conversations.values() ?? []) {
        const own = linked.find((thread) => thread.memberId === state?.people.me);
        if (own === undefined || linked.length <= 1) continue;
        others.set(
          own.threadId,
          linked.flatMap(({ threadId }) => (threadId === own.threadId ? [] : [threadId])),
        );
      }
      if (others.size === 0) return unmarked;
      return (threads: ThreadShells): ThreadShells => {
        const byId = new Map(threads.map((thread) => [thread.id, thread]));
        return threads.map((thread) => {
          const activityAt = others.get(thread.id)?.reduce<DateTime.Utc | undefined>((at, id) => {
            const other = byId.get(id);
            return other === undefined ? at : later(at, spokeAt(other));
          }, undefined);
          if (activityAt === undefined) return thread;
          let copy = copies.get(thread);
          if (copy?.conversationActivityAt.epochMilliseconds !== activityAt.epochMilliseconds) {
            copies.set(thread, (copy = { ...thread, conversationActivityAt: activityAt }));
          }
          return copy;
        });
      };
    }).pipe(Atom.withLabel(`environment-conversation-activity:${environmentId}`)),
  );
}

/** One conversation of an environment, whoever takes part in it. */
export interface EnvironmentConversation {
  /** The thread this person opens it in: their own, else where it started. */
  readonly threadId: ThreadId;
  /** Has the title and project, which every thread of the conversation shares. */
  readonly thread: EnvironmentThreadShell;
  /** The thread whose state says most about the conversation right now. */
  readonly statusThread: EnvironmentThreadShell;
  /** Every thread of it that this client holds; older settled ones load later. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Who takes part; empty in a personal environment. */
  readonly people: ReadonlyArray<Member>;
  readonly joined: boolean;
  readonly lastActivityAt: string;
  /** Everyone who takes part has settled their own thread. */
  readonly settled: boolean;
}

/** What a person looking for something to do wants to see first. */
const STATUS_RANK: Record<ThreadListStatus, number> = {
  approval: 10,
  input: 9,
  action: 8,
  request: 7,
  preparing: 6,
  working: 6,
  waiting: 5,
  connecting: 4,
  reconnecting: 4,
  offline: 4,
  failed: 3,
  limited: 3,
  ready: 0,
};

const latestActivityOf = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
  let latest = "";
  for (const { latestRun, latestUserMessageAt } of threads) {
    for (const at of [latestUserMessageAt, latestRun?.requestedAt, latestRun?.completedAt]) {
      if (at != null && at > latest) latest = at;
    }
  }
  return latest;
};

/**
 * An environment's conversations, latest activity first. `threads` holds the listed threads of
 * this environment, other people's included. Without `state` the environment is personal and
 * every thread is a conversation of its own.
 */
export function environmentConversations(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  state: MultiplayerState | null,
): ReadonlyArray<EnvironmentConversation> {
  const byConversation = new Map<ThreadId, EnvironmentThreadShell[]>();
  for (const thread of threads) {
    const id = state === null ? thread.id : memberThreadOf(state, thread.id).conversationId;
    const group = byConversation.get(id);
    if (group === undefined) byConversation.set(id, [thread]);
    else group.push(thread);
  }
  return [...byConversation]
    .map(([conversationId, group]): EnvironmentConversation => {
      const threadId =
        state === null ? conversationId : conversationThreadId(state, conversationId);
      const thread =
        group.find(({ id }) => id === threadId) ??
        group.find(({ id }) => id === conversationId) ??
        group[0]!;
      const used = group.filter(({ itemCount }) => itemCount > 0);
      const statusThread = group.reduce(
        (best, next) =>
          STATUS_RANK[resolveThreadListStatus(next)] > STATUS_RANK[resolveThreadListStatus(best)]
            ? next
            : best,
        thread,
      );
      const taking =
        state === null
          ? used
          : used.filter(({ id }) => hasJoined(state, id, memberThreadOf(state, id).memberId));
      return {
        threadId,
        thread,
        statusThread,
        threads: group,
        people: state === null ? [] : participantsOf(state, conversationId),
        joined: state === null || hasJoined(state, conversationId, state.people.me),
        lastActivityAt: latestActivityOf(group) || thread.createdAt,
        settled: (taking.length > 0 ? taking : group).every(
          ({ settledOverride }) => settledOverride === "settled",
        ),
      };
    })
    .sort((left, right) =>
      left.lastActivityAt === right.lastActivityAt
        ? left.threadId < right.threadId
          ? -1
          : 1
        : left.lastActivityAt > right.lastActivityAt
          ? -1
          : 1,
    );
}

export function createEnvironmentConversationAtoms(input: {
  readonly stateAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  readonly shells: Pick<
    ReturnType<typeof createEnvironmentThreadShellAtoms>,
    "threadShellsAtom" | "hiddenThreadKeysAtom" | "delegatedUnderParentAtom"
  >;
}) {
  return Atom.family((environmentId: EnvironmentId) => {
    const threadsAtom = quietThreadShellList(
      Atom.make((get) => {
        const threads = get(input.shells.threadShellsAtom);
        const hidden = get(input.shells.hiddenThreadKeysAtom);
        const underParent = get(input.shells.delegatedUnderParentAtom);
        const movedCopies = movedThreadCopyKeys(threads);
        return threads.filter((thread) => {
          if (thread.environmentId !== environmentId || thread.archivedAt !== null) return false;
          const ref = { environmentId, threadId: thread.id };
          const key = threadKey(ref);
          return (
            !hidden.has(key) &&
            !movedCopies.has(key) &&
            !isShownUnderParent(ref, thread.lineage, underParent)
          );
        });
      }),
    );
    return Atom.make((get) =>
      environmentConversations(get(threadsAtom), get(input.stateAtom(environmentId))),
    ).pipe(Atom.withLabel(`environment-conversations:${environmentId}`));
  });
}
