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
  isBeforeCaptain,
  isMessageShownByCaptain,
  isShownByCaptain,
} from "@t3tools/shared/captain";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";

/*
 * A captain's thread for someone who was let into it alone: what its owner sees in the chat and
 * nothing of the work behind it. Their device never gets the rest, not even to hide it.
 */

type Captain = OrchestrationV2AppThread["captain"];

/** Null for what the captain's chat hides, and for news of threads this person cannot open. */
export function captainItem(
  captain: Captain,
  item: OrchestrationV2TurnItem,
): OrchestrationV2TurnItem | null {
  if (captain == null) return item;
  if (!isShownByCaptain(item, captain)) return null;
  if (item.type === "system_notice" && item.captainThread !== undefined) return null;
  if (isBeforeCaptain(captain, item.startedAt ?? item.updatedAt)) return item;
  // The call can hold more than the message, such as the script OpenCode sent it from.
  if (item.type === "dynamic_tool") {
    return { ...item, input: null, output: { sentMessage: sentMessageFromToolItem(item) } };
  }
  if (item.type !== "handoff") return item;
  const { summary: _summary, ...handoff } = item;
  return handoff;
}

const captainRows = <Row extends { readonly item: OrchestrationV2TurnItem }>(
  captain: Captain,
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> =>
  rows.flatMap((row) => {
    const item = captainItem(captain, row.item);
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

export function captainProjection(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  const { captain } = projection.thread;
  if (captain == null) return projection;
  const earlierRuns = new Set(
    projection.runs.flatMap((run) => (isBeforeCaptain(captain, run.requestedAt) ? [run.id] : [])),
  );
  return {
    ...projection,
    thread: captainThread(projection.thread),
    runs: projection.runs.map(captainRun),
    nodes: projection.nodes.filter(
      (node) => node.kind === "root_turn" || isBeforeCaptain(captain, node.startedAt),
    ),
    subagents: projection.subagents.filter((task) => isBeforeCaptain(captain, task.startedAt)),
    plans: projection.plans.filter(
      (plan) =>
        plan.runId !== null &&
        earlierRuns.has(plan.runId) &&
        (plan.kind !== "todo_list" ||
          plan.reportedByRunId === undefined ||
          earlierRuns.has(plan.reportedByRunId)),
    ),
    runtimeRequests: projection.runtimeRequests.filter((request) =>
      isBeforeCaptain(captain, request.createdAt),
    ),
    messages: projection.messages.filter((message) => isMessageShownByCaptain(message, captain)),
    turnItems: projection.turnItems.flatMap((item) => captainItem(captain, item) ?? []),
    visibleTurnItems: captainRows(captain, projection.visibleTurnItems),
    providerThreads: projection.providerThreads.map((thread) => ({
      ...thread,
      pendingBackgroundTasks: [],
      goal: null,
    })),
    checkpoints: projection.checkpoints.filter((checkpoint) =>
      isBeforeCaptain(captain, checkpoint.capturedAt),
    ),
    contextHandoffs: [],
    contextTransfers: [],
  };
}

export const captainHistoryPage = (
  captain: Captain,
  page: OrchestrationV2ThreadHistoryPage,
): OrchestrationV2ThreadHistoryPage =>
  captain == null
    ? page
    : {
        ...page,
        items: captainRows(captain, page.items),
        ...(page.subagents === undefined
          ? {}
          : {
              subagents: page.subagents.filter((task) => isBeforeCaptain(captain, task.startedAt)),
            }),
        ...(page.messages === undefined
          ? {}
          : {
              messages: page.messages.filter((message) =>
                isMessageShownByCaptain(message, captain),
              ),
            }),
      };

const threadOf = (event: OrchestrationV2DomainEvent): OrchestrationV2AppThread | null =>
  "lineage" in event.payload && "projectId" in event.payload ? event.payload : null;

function captainEvent(
  captain: NonNullable<Captain>,
  event: OrchestrationV2DomainEvent,
): OrchestrationV2DomainEvent | null {
  const keepIf = (shown: boolean) => (shown ? event : null);
  switch (event.type) {
    case "message.updated":
      return keepIf(isMessageShownByCaptain(event.payload, captain));
    case "turn-item.updated": {
      const payload = captainItem(captain, event.payload);
      return payload === null ? null : { ...event, payload };
    }
    case "run.created":
    case "run.updated":
      return { ...event, payload: captainRun(event.payload) };
    case "node.updated":
      return keepIf(
        event.payload.kind === "root_turn" || isBeforeCaptain(captain, event.payload.startedAt),
      );
    case "subagent.updated":
      return keepIf(isBeforeCaptain(captain, event.payload.startedAt));
    case "runtime-request.updated":
      return keepIf(isBeforeCaptain(captain, event.payload.createdAt));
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
 * Reduces one thread's stream, in order: the thread can become a captain, or stop being one, while
 * it is read. Goes before anything that turns text into deltas. Null for what is left out.
 */
export function makeCaptainStreamFilter(initial?: Captain) {
  let captain = initial;
  return (item: OrchestrationV2ThreadStreamItem): OrchestrationV2ThreadStreamItem | null => {
    if (item.kind === "snapshot") {
      captain = item.projection.thread.captain;
      return { ...item, projection: captainProjection(item.projection) };
    }
    if (item.kind === "text-delta") return captain == null ? item : null;
    if (item.kind !== "event") return item;
    const thread = threadOf(item.event);
    if (thread !== null) captain = thread.captain;
    if (captain == null) return item;
    const event = captainEvent(captain, item.event);
    return event === null ? null : { ...item, event };
  };
}
