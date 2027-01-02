import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  type CaptainTerm,
  currentCaptainTerm,
  isDuringCaptain,
  isItemDuringCaptain,
  isMessageShownByCaptain,
  isShownByCaptain,
} from "@t3tools/shared/captain";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";

/*
 * A captain's thread for someone who was let into it alone: what its owner sees in the chat and
 * nothing of the work behind it. Their device never gets the rest, not even to hide it. What counts
 * is when something was written, so it stays out once the thread is an ordinary one again. The terms
 * come from `readCaptainTerms`.
 */

type Terms = ReadonlyArray<CaptainTerm>;

/** Null for what the captain's chat hides, and for news of threads this person cannot open. */
export function captainItem(
  terms: Terms,
  item: OrchestrationV2TurnItem,
): OrchestrationV2TurnItem | null {
  if (terms.length === 0) return item;
  if (!isShownByCaptain(item, terms)) return null;
  if (item.type === "system_notice" && item.captainThread !== undefined) return null;
  // The call can hold more than the message, such as the script OpenCode sent it from.
  if (item.type === "dynamic_tool" && isItemDuringCaptain(terms, item)) {
    return { ...item, input: null, output: { sentMessage: sentMessageFromToolItem(item) } };
  }
  // A summary repeats what came before it, so one made later can hold what the captain hid.
  if (item.type !== "handoff" && item.type !== "compaction") return item;
  const at = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
  if (terms.every(({ from }) => at < Date.parse(from))) return item;
  const { summary: _summary, ...shown } = item;
  return shown;
}

const captainRows = <Row extends { readonly item: OrchestrationV2TurnItem }>(
  terms: Terms,
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> =>
  rows.flatMap((row) => {
    const item = captainItem(terms, row.item);
    return item === null ? [] : [item === row.item ? row : { ...row, item }];
  });

const captainThread = (thread: OrchestrationV2AppThread): OrchestrationV2AppThread => {
  if (thread.captain == null) return thread;
  const { linkedThreads: _linked, ...shown } = thread;
  return { ...shown, captain: { promotedAt: thread.captain.promotedAt } };
};

const captainRun = (run: OrchestrationV2Run): OrchestrationV2Run => {
  const { output: _output, restartCancelledBackgroundWork: _work, ...shown } = run;
  return shown;
};

/** The terms with the role this record of the thread has, which may have changed since they were read. */
const termsWith = (terms: Terms, thread: OrchestrationV2AppThread): Terms => {
  const ended = terms.filter(({ until }) => until !== null);
  const open = terms.find(({ until }) => until === null);
  if (thread.captain != null) return [...ended, ...currentCaptainTerm(thread.captain)];
  const until = thread.captainEndedAt;
  return open === undefined || until == null ? ended : [...ended, { from: open.from, until }];
};

const isPlanShown = (
  plan: OrchestrationV2ThreadProjection["plans"][number],
  isRunShown: (runId: OrchestrationV2Run["id"]) => boolean,
): boolean =>
  plan.runId !== null &&
  isRunShown(plan.runId) &&
  (plan.kind !== "todo_list" ||
    plan.reportedByRunId === undefined ||
    isRunShown(plan.reportedByRunId));

export function captainProjection(
  terms: Terms,
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  if (terms.length === 0) return projection;
  const shownRuns = new Set(
    projection.runs.flatMap((run) => (isDuringCaptain(terms, run.requestedAt) ? [] : [run.id])),
  );
  return {
    ...projection,
    thread: captainThread(projection.thread),
    runs: projection.runs.map(captainRun),
    nodes: projection.nodes.filter(
      (node) => node.kind === "root_turn" || !isDuringCaptain(terms, node.startedAt),
    ),
    subagents: projection.subagents.filter((task) => !isDuringCaptain(terms, task.startedAt)),
    plans: projection.plans.filter((plan) => isPlanShown(plan, (id) => shownRuns.has(id))),
    runtimeRequests: projection.runtimeRequests.filter(
      (request) => !isDuringCaptain(terms, request.createdAt),
    ),
    messages: projection.messages.filter((message) => isMessageShownByCaptain(message, terms)),
    turnItems: projection.turnItems.flatMap((item) => captainItem(terms, item) ?? []),
    visibleTurnItems: captainRows(terms, projection.visibleTurnItems),
    providerThreads: projection.providerThreads.map((thread) => ({
      ...thread,
      pendingBackgroundTasks: [],
      goal: null,
    })),
    checkpoints: projection.checkpoints.filter(
      (checkpoint) => !isDuringCaptain(terms, checkpoint.capturedAt),
    ),
    contextHandoffs: [],
    contextTransfers: [],
  };
}

export const captainHistoryPage = (
  terms: Terms,
  page: OrchestrationV2ThreadHistoryPage,
): OrchestrationV2ThreadHistoryPage =>
  terms.length === 0
    ? page
    : {
        ...page,
        items: captainRows(terms, page.items),
        ...(page.subagents === undefined
          ? {}
          : {
              subagents: page.subagents.filter((task) => !isDuringCaptain(terms, task.startedAt)),
            }),
        ...(page.messages === undefined
          ? {}
          : {
              messages: page.messages.filter((message) => isMessageShownByCaptain(message, terms)),
            }),
      };

const threadOf = (event: OrchestrationV2DomainEvent): OrchestrationV2AppThread | null =>
  "lineage" in event.payload && "projectId" in event.payload ? event.payload : null;

function captainEvent(
  terms: Terms,
  event: OrchestrationV2DomainEvent,
  isRunShown: (runId: OrchestrationV2Run["id"]) => boolean,
): OrchestrationV2DomainEvent | null {
  const keepIf = (shown: boolean) => (shown ? event : null);
  switch (event.type) {
    case "message.updated":
      return keepIf(isMessageShownByCaptain(event.payload, terms));
    case "turn-item.updated": {
      const payload = captainItem(terms, event.payload);
      return payload === null ? null : { ...event, payload };
    }
    case "run.created":
    case "run.updated":
      return { ...event, payload: captainRun(event.payload) };
    case "node.updated":
      return keepIf(
        event.payload.kind === "root_turn" || !isDuringCaptain(terms, event.payload.startedAt),
      );
    case "subagent.updated":
      return keepIf(!isDuringCaptain(terms, event.payload.startedAt));
    case "runtime-request.updated":
      return keepIf(!isDuringCaptain(terms, event.payload.createdAt));
    case "plan.updated":
      return keepIf(isPlanShown(event.payload, isRunShown));
    case "checkpoint.captured":
      return keepIf(!isDuringCaptain(terms, event.payload.capturedAt));
    case "run-attempt.created":
    case "run-attempt.updated":
    case "provider-turn.updated":
      return event;
    default: {
      // Any other record says what the captain does, or may come to.
      const thread = threadOf(event);
      return thread === null
        ? null
        : ({ ...event, payload: captainThread(thread) } as OrchestrationV2DomainEvent);
    }
  }
}

/**
 * Reduces one thread's stream, in order, from its snapshot on: the thread can become a captain, or
 * stop being one, while it is read. Goes before anything that turns text into deltas. Null for what
 * is left out. The thread's own records make up for a change since the terms were read.
 */
export function makeCaptainStreamFilter(
  initial: Terms,
  runs: OrchestrationV2ThreadProjection["runs"] = [],
) {
  let terms = initial;
  const runTimes = new Map(runs.map((run) => [run.id, run.requestedAt]));
  const isRunShown = (runId: OrchestrationV2Run["id"]) =>
    !isDuringCaptain(terms, runTimes.get(runId));
  return (item: OrchestrationV2ThreadStreamItem): OrchestrationV2ThreadStreamItem | null => {
    if (item.kind === "snapshot") {
      terms = termsWith(terms, item.projection.thread);
      for (const run of item.projection.runs) runTimes.set(run.id, run.requestedAt);
      return { ...item, projection: captainProjection(terms, item.projection) };
    }
    if (item.kind === "text-delta") return terms.some(({ until }) => until === null) ? null : item;
    if (item.kind !== "event") return item;
    const { event } = item;
    const thread = threadOf(event);
    if (thread !== null) terms = termsWith(terms, thread);
    if (event.type === "run.created" || event.type === "run.updated") {
      runTimes.set(event.payload.id, event.payload.requestedAt);
    }
    if (terms.length === 0) return item;
    const shown = captainEvent(terms, event, isRunShown);
    return shown === null ? null : { ...item, event: shown };
  };
}
