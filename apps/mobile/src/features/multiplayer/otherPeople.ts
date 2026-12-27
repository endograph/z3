import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/multiplayer";
import {
  conversationThreadId,
  hasJoined,
  type MultiplayerState,
} from "@t3tools/client-runtime/state/multiplayer";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type {
  OrchestrationV2AppThreadLineage,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";

export type SharedEnvironments = ReadonlyMap<EnvironmentId, MultiplayerState>;

interface ThreadNode {
  readonly id: ThreadId;
  readonly lineage: Pick<OrchestrationV2AppThreadLineage, "parentThreadId">;
}

const MAX_LINEAGE = 32;

/**
 * Whose agent works in a thread. A subagent is its parent's, also before the server says so.
 * A thread nobody has a record for is older than sharing, so it is the owner's.
 */
export function threadMemberId(
  state: MultiplayerState,
  thread: ThreadNode,
  find: (id: ThreadId) => ThreadNode | undefined = () => undefined,
): MemberId {
  let current = thread;
  for (let depth = 0; depth < MAX_LINEAGE; depth += 1) {
    const known = state.threads.get(current.id);
    if (known !== undefined) return known.memberId;
    const parentId = current.lineage.parentThreadId;
    if (parentId === null || parentId === current.id) break;
    const parent = state.threads.get(parentId);
    if (parent !== undefined) return parent.memberId;
    const next = find(parentId);
    if (next === undefined) break;
    current = next;
  }
  return OWNER_MEMBER_ID;
}

const NO_TASKS: NonNullable<OrchestrationV2ThreadShell["pendingBackgroundTasks"]> = [];
const quieted = new WeakMap<OrchestrationV2ThreadShell, OrchestrationV2ThreadShell>();

/** Another person's thread: it still shows as working, but nothing in it asks for this person. */
function withoutRequests(thread: OrchestrationV2ThreadShell): OrchestrationV2ThreadShell {
  let quiet = quieted.get(thread);
  if (quiet === undefined) {
    quiet = {
      ...thread,
      pendingRuntimeRequest: null,
      hasActionableProposedPlan: false,
      pendingGuestMessageCount: 0,
      limitRecovery: null,
      pendingBackgroundTasks: (thread.pendingBackgroundTasks ?? NO_TASKS).map(
        ({ needsUserAction: _needs, needsUserActionAt: _at, ...task }) => task,
      ),
      // The server keeps one read mark, its person's. This person's would never clear it.
      lastVisitedAt: thread.updatedAt,
    };
    quieted.set(thread, quiet);
  }
  return quiet;
}

/** A shell snapshot in which only this person's own agents wait on them. */
export function quietOtherPeople(
  state: MultiplayerState,
  snapshot: OrchestrationV2ShellSnapshot,
): OrchestrationV2ShellSnapshot {
  let byId: Map<ThreadId, OrchestrationV2ThreadShell> | undefined;
  const find = (id: ThreadId) =>
    (byId ??= new Map(snapshot.threads.map((thread) => [thread.id, thread]))).get(id);
  let changed = false;
  const threads = snapshot.threads.map((thread) => {
    if (threadMemberId(state, thread, find) === state.people.me) return thread;
    changed = true;
    return withoutRequests(thread);
  });
  return changed ? { ...snapshot, threads } : snapshot;
}

const NOTHING: ReadonlyArray<never> = [];

/**
 * What this person's screen controls in another person's thread: nothing. What was said there
 * shows through the shared timeline instead, so the thread itself reads as empty and idle.
 */
export function readOnlyThreadState(
  state: MultiplayerState,
  thread: EnvironmentThreadState,
): EnvironmentThreadState {
  const projection = Option.getOrNull(thread.data);
  if (projection === null || threadMemberId(state, projection.thread) === state.people.me) {
    return thread;
  }
  const empty: OrchestrationV2ThreadProjection = {
    ...projection,
    thread: { ...projection.thread, limitRecovery: null, guestShare: null },
    runs: NOTHING,
    attempts: NOTHING,
    nodes: NOTHING,
    subagents: NOTHING,
    providerSessions: NOTHING,
    providerThreads: NOTHING,
    providerTurns: NOTHING,
    runtimeRequests: NOTHING,
    messages: NOTHING,
    plans: NOTHING,
    turnItems: NOTHING,
    checkpointScopes: NOTHING,
    checkpoints: NOTHING,
    contextHandoffs: NOTHING,
    contextTransfers: NOTHING,
    visibleTurnItems: NOTHING,
  };
  return { ...thread, data: Option.some(empty), history: { ...thread.history, gaps: NOTHING } };
}

/** The shell to go with `readOnlyThreadState`: no run to stop, queue to resume or work to end. */
export function idleThreadShell(thread: OrchestrationV2ThreadShell): OrchestrationV2ThreadShell {
  return {
    ...withoutRequests(thread),
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "idle",
    lastError: null,
    lastErrorClass: null,
    lastErrorCode: null,
    usageLimitResetAt: null,
    pendingBackgroundTasks: NO_TASKS,
    runningSubagentCount: 0,
    goal: null,
  };
}

/** The conversations this person takes part in, and everything in their own environments. */
export function threadsOfInterest<
  Thread extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(shared: SharedEnvironments, threads: ReadonlyArray<Thread>): ReadonlyArray<Thread> {
  if (shared.size === 0) return threads;
  return threads.filter((thread) => {
    const state = shared.get(thread.environmentId);
    return state === undefined || hasJoined(state, thread.id, state.people.me);
  });
}

/** What Attention may list: this person's threads, and others' in their conversations at work. */
export function attentionThreads(
  shared: SharedEnvironments,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (shared.size === 0) return threads;
  return threadsOfInterest(shared, threads).filter((thread) => {
    const state = shared.get(thread.environmentId);
    return (
      state === undefined ||
      threadMemberId(state, thread) === state.people.me ||
      isThreadWorking(thread)
    );
  });
}

/** Rewrites hits in linked threads to the one this person opens, once per conversation. */
export function conversationMatches<
  Match extends { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
>(shared: SharedEnvironments, matches: ReadonlyArray<Match>): ReadonlyArray<Match> {
  if (shared.size === 0) return matches;
  const seen = new Set<string>();
  return matches.flatMap((match) => {
    const state = shared.get(match.environmentId);
    if (state === undefined) return [match];
    const threadId = conversationThreadId(state, match.threadId);
    const key = `${match.environmentId} ${threadId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [threadId === match.threadId ? match : { ...match, threadId }];
  });
}

/** One thing another person or their agent said, as a row of this person's feed. */
export interface SharedMessageFeedEntry {
  readonly type: "shared-message";
  readonly id: string;
  readonly createdAt: string;
  readonly entry: SharedTimelineEntry;
}

/** Places what others said by time. Agents still at work stay at the end. */
export function mergeSharedMessages<Row extends { readonly createdAt: string }>(
  rows: ReadonlyArray<Row>,
  entries: ReadonlyArray<SharedTimelineEntry>,
): ReadonlyArray<Row | SharedMessageFeedEntry> {
  if (entries.length === 0) return rows;
  const merged: Array<Row | SharedMessageFeedEntry> = [];
  let next = 0;
  for (const row of rows) {
    while (next < entries.length && entries[next]!.createdAt < row.createdAt) {
      merged.push(sharedMessage(entries[next++]!));
    }
    merged.push(row);
  }
  while (next < entries.length) merged.push(sharedMessage(entries[next++]!));
  return merged;
}

const sharedMessages = new WeakMap<SharedTimelineEntry, SharedMessageFeedEntry>();

function sharedMessage(entry: SharedTimelineEntry): SharedMessageFeedEntry {
  let row = sharedMessages.get(entry);
  if (row === undefined) {
    row = { type: "shared-message", id: entry.id, createdAt: entry.createdAt, entry };
    sharedMessages.set(entry, row);
  }
  return row;
}
