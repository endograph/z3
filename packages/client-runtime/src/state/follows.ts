import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Member } from "@t3tools/contracts/multiplayer";
import {
  latestResultCompletedAt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ThreadFollow, ThreadFollowsEvent } from "@t3tools/contracts/threadFollows";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { memberThreadOf, type MultiplayerState, otherMemberOf } from "./multiplayer.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentThreadState } from "./threadState.ts";

type ThreadLinks = ReadonlyMap<ThreadId, ReadonlyArray<ThreadId>>;

/** Which of an environment's threads follow which, from both ends. */
export interface FollowGraph {
  readonly sources: ThreadLinks;
  readonly followers: ThreadLinks;
}

const NO_FOLLOWS: FollowGraph = { sources: new Map(), followers: new Map() };

const linked = (links: ThreadLinks, from: ThreadId, to: ThreadId): ThreadLinks => {
  const known = links.get(from) ?? [];
  return known.includes(to) ? links : new Map(links).set(from, [...known, to]);
};
const unlinked = (links: ThreadLinks, from: ThreadId, to: ThreadId): ThreadLinks =>
  new Map(links).set(
    from,
    (links.get(from) ?? []).filter((id) => id !== to),
  );
const followed = (graph: FollowGraph, { threadId, sourceThreadId }: ThreadFollow): FollowGraph => ({
  sources: linked(graph.sources, threadId, sourceThreadId),
  followers: linked(graph.followers, sourceThreadId, threadId),
});

export function applyThreadFollowsEvent(
  graph: FollowGraph | null,
  event: ThreadFollowsEvent,
): FollowGraph | null {
  if (event.type === "snapshot") return event.follows.reduce(followed, NO_FOLLOWS);
  if (graph === null) return null;
  const { threadId, sourceThreadId } = event.follow;
  return event.type === "followed"
    ? followed(graph, event.follow)
    : {
        sources: unlinked(graph.sources, threadId, sourceThreadId),
        followers: unlinked(graph.followers, sourceThreadId, threadId),
      };
}

const NO_THREADS: ReadonlyArray<ThreadId> = [];
export const sourcesOf = (graph: FollowGraph | null, threadId: ThreadId) =>
  graph?.sources.get(threadId) ?? NO_THREADS;
export const followersOf = (graph: FollowGraph | null, threadId: ThreadId) =>
  graph?.followers.get(threadId) ?? NO_THREADS;

type JoinableThread = Pick<EnvironmentThreadShell, "id" | "projectId" | "worktreePath">;

/**
 * This person's thread beside someone else's: the two follow each other from one checkout, however
 * that came about. Join opens it again.
 */
export function joinedThreadOf(
  state: MultiplayerState | null,
  graph: FollowGraph | null,
  source: JoinableThread,
  find: (threadId: ThreadId) => JoinableThread | null | undefined,
): ThreadId | null {
  if (state === null || otherMemberOf(state, source.id) === undefined) return null;
  const followed = sourcesOf(graph, source.id);
  const own = followersOf(graph, source.id).find((threadId) => {
    if (!followed.includes(threadId)) return false;
    if (memberThreadOf(state, threadId).memberId !== state.people.me) return false;
    const thread = find(threadId);
    return (
      thread != null &&
      thread.projectId === source.projectId &&
      thread.worktreePath === source.worktreePath
    );
  });
  return own ?? null;
}

export function createJoinedThreadAtom(input: {
  readonly multiplayerAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  readonly graphAtom: (environmentId: EnvironmentId) => Atom.Atom<FollowGraph | null>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<JoinableThread | null>;
}) {
  const family = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get) => {
      const find = (id: ThreadId) => get(input.threadShellAtom({ environmentId, threadId: id }));
      const source = find(threadId);
      return source === null
        ? null
        : joinedThreadOf(
            get(input.multiplayerAtom(environmentId)),
            get(input.graphAtom(environmentId)),
            source,
            find,
          );
    }).pipe(Atom.withLabel(`environment-joined-thread:${key}`));
  });
  return (ref: ScopedThreadRef) => family(threadKey(ref));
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
 * Marks each of this person's threads with when someone else's it follows last had news, so the
 * unread state every list already has covers that too. Their own followed threads have rows.
 */
export function createFollowedActivityAtom(
  stateAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>,
  graphAtom: (environmentId: EnvironmentId) => Atom.Atom<FollowGraph | null>,
) {
  const copies = new WeakMap<
    OrchestrationV2ThreadShell,
    OrchestrationV2ThreadShell & { readonly followedActivityAt: DateTime.Utc }
  >();
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const state = get(stateAtom(environmentId));
      const others = new Map<ThreadId, ReadonlyArray<ThreadId>>();
      if (state !== null) {
        for (const [threadId, sources] of get(graphAtom(environmentId))?.sources ?? []) {
          if (memberThreadOf(state, threadId).memberId !== state.people.me) continue;
          const theirs = sources.filter((id) => otherMemberOf(state, id) !== undefined);
          if (theirs.length > 0) others.set(threadId, theirs);
        }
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
          if (copy?.followedActivityAt.epochMilliseconds !== activityAt.epochMilliseconds) {
            copies.set(thread, (copy = { ...thread, followedActivityAt: activityAt }));
          }
          return copy;
        });
      };
    }).pipe(Atom.withLabel(`environment-followed-activity:${environmentId}`)),
  );
}

export type SharedActivity =
  | { readonly type: "message" }
  | { readonly type: "queued" }
  | { readonly type: "working"; readonly detail: string | null }
  | { readonly type: "waiting" }
  | { readonly type: "stopped" }
  /** They put their own thread away, which changes nobody else's. */
  | { readonly type: "settled" };

/** One thing that was said in a followed thread, for the timeline of the thread that follows it. */
export interface SharedTimelineEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly threadId: ThreadId;
  readonly title: string;
  /** Whose thread it is, when it is someone else's. */
  readonly member: Pick<Member, "id" | "name"> | null;
  readonly author: "person" | "agent";
  readonly text: string;
  readonly attachments: number;
  readonly activity: SharedActivity;
  /** The run anyone may stop, while it works or waits. */
  readonly activeRunId: RunId | null;
}

/** What an agent does right now, in the words its own thread uses for the row. */
const describeStep = (item: OrchestrationV2TurnItem | undefined): string | null => {
  if (item === undefined) return null;
  switch (item.type) {
    case "command_execution":
      return item.input ?? null;
    case "file_change":
      return item.title ?? null;
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return null;
    default:
      return "title" in item && typeof item.title === "string" ? item.title : null;
  }
};

/**
 * What a followed thread adds to a follower's timeline: each request a person made and the last
 * thing its agent said about it. The steps in between stay in the thread, which Inspect opens.
 */
export function sharedTimelineEntries(
  projection: OrchestrationV2ThreadProjection,
  member: Pick<Member, "id" | "name"> | null,
): ReadonlyArray<SharedTimelineEntry> {
  const { id: threadId, title } = projection.thread;
  const entries: SharedTimelineEntry[] = [];
  for (const message of projection.messages) {
    if (message.role !== "user" || message.createdBy !== "user") continue;
    entries.push({
      id: `shared:${message.id}`,
      createdAt: DateTime.formatIso(message.createdAt),
      threadId,
      title,
      member,
      author: "person",
      text: message.text,
      attachments: message.attachments.length,
      activity: { type: "message" },
      activeRunId: null,
    });
  }
  for (const run of projection.runs) {
    if (run.status === "queued") {
      entries.push({
        id: `shared-run:${run.id}`,
        createdAt: DateTime.formatIso(run.requestedAt),
        threadId,
        title,
        member,
        author: "agent",
        text: "",
        attachments: 0,
        activity: { type: "queued" },
        activeRunId: null,
      });
      continue;
    }
    const active = run.completedAt === null;
    const reply = projection.messages.findLast(
      (message) => message.role === "assistant" && message.runId === run.id && message.text !== "",
    );
    if (!active && reply === undefined && run.status === "completed") continue;
    const waiting =
      active && projection.runtimeRequests.some((request) => request.status === "pending");
    const step = active
      ? projection.turnItems.findLast(
          (item) => item.runId === run.id && item.type !== "user_message",
        )
      : undefined;
    entries.push({
      id: `shared-run:${run.id}`,
      // A running agent stays at the end; once done it stands where its own thread has the reply.
      createdAt: active
        ? "9999"
        : DateTime.formatIso(reply?.createdAt ?? run.completedAt ?? run.requestedAt),
      threadId,
      title,
      member,
      author: "agent",
      text: reply?.text ?? "",
      attachments: 0,
      activity: waiting
        ? { type: "waiting" }
        : active
          ? { type: "working", detail: describeStep(step) }
          : run.status === "completed"
            ? { type: "message" }
            : { type: "stopped" },
      activeRunId: active ? run.id : null,
    });
  }
  // Your own has a row that says so. An unused one was never anything to be done with.
  if (
    member !== null &&
    projection.thread.settledOverride === "settled" &&
    projection.thread.settledAt !== null &&
    entries.length > 0
  ) {
    entries.push({
      id: `shared-settled:${threadId}`,
      createdAt: DateTime.formatIso(projection.thread.settledAt),
      threadId,
      title,
      member,
      author: "person",
      text: "",
      attachments: 0,
      activity: { type: "settled" },
      activeRunId: null,
    });
  }
  return entries;
}

const NO_ENTRIES: ReadonlyArray<SharedTimelineEntry> = [];

export function createThreadFollowAtoms<R, ER, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
  input: {
    /** Whether the server answers `threadFollows.*`. */
    readonly isSupportedAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
    readonly threadStateAtom: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
    readonly multiplayerAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  },
) {
  const subscription = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:thread-follows",
    tag: WS_METHODS.threadFollowsSubscribe,
    transform: (events) =>
      events.pipe(
        Stream.scan((): FollowGraph | null => null, applyThreadFollowsEvent),
        Stream.drop(1),
      ),
  });
  /** Null while loading and on a server where threads cannot follow each other. */
  const graphAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      get(input.isSupportedAtom(environmentId))
        ? Option.getOrNull(AsyncResult.value(get(subscription({ environmentId, input: {} }))))
        : null,
    ).pipe(Atom.withLabel(`environment-thread-follows:${environmentId}`)),
  );
  const entriesAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): ReadonlyArray<SharedTimelineEntry> => {
      const detail = AsyncResult.getOrElse(
        get(input.threadStateAtom(environmentId, threadId)),
        () => null,
      );
      const projection = detail === null ? null : Option.getOrNull(detail.data);
      if (projection === null) return NO_ENTRIES;
      const member = otherMemberOf(get(input.multiplayerAtom(environmentId)), threadId);
      return sharedTimelineEntries(projection, member ?? null);
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-entries:${key}`));
  });
  const entriesAtom = (ref: ScopedThreadRef) => entriesAtomFamily(threadKey(ref));
  const timelineAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): ReadonlyArray<SharedTimelineEntry> => {
      const entries = sourcesOf(get(graphAtom(environmentId)), threadId).flatMap((source) =>
        get(entriesAtom({ environmentId, threadId: source })),
      );
      return entries.length === 0
        ? NO_ENTRIES
        : entries.sort((left, right) =>
            left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
          );
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-followed-timeline:${key}`));
  });

  return {
    graphAtom,
    /** What was said in one thread, as its followers show it. */
    entriesAtom,
    /** What was said in every thread this one follows, oldest first. */
    timelineAtom: (ref: ScopedThreadRef) => timelineAtomFamily(threadKey(ref)),
    set: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-follows:set",
      tag: WS_METHODS.threadFollowsSet,
    }),
  };
}
