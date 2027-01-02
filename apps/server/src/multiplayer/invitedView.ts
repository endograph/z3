import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Notification,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import { guestTurnItem } from "../guest/GuestShareService.ts";
import { type CaptainTerm, isDuringCaptain } from "@t3tools/shared/captain";

import { captainHistoryPage, makeCaptainStreamFilter } from "../orchestration-v2/captainView.ts";

/*
 * What someone invited to one thread is sent of it. The records that name other threads, folders,
 * accounts or environments keep only the fields listed here, so that a field added upstream stays
 * hidden until someone decides about it.
 */

const pick = <T extends object, const K extends keyof T>(value: T, keys: ReadonlyArray<K>) =>
  Object.fromEntries(keys.flatMap((key) => (key in value ? [[key, value[key]]] : []))) as Pick<
    T,
    K
  >;

const SHARED_THREAD_FIELDS = [
  "id",
  "projectId",
  "title",
  "createdBy",
  "creationSource",
  "providerInstanceId",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "createdAt",
  "updatedAt",
  "archivedAt",
  "settledOverride",
  "settledAt",
  "unsettledAt",
  "deletedAt",
  "lastResultAt",
] as const;

/** The thread stands alone: no parent, fork source, folder or provider conversation. */
const standsAlone = (id: OrchestrationV2AppThread["id"]) => ({
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  forkedFrom: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
});

const invitedThread = (thread: OrchestrationV2AppThread): OrchestrationV2AppThread => ({
  ...pick(thread, SHARED_THREAD_FIELDS),
  ...standsAlone(thread.id),
  lastVisitedAt: null,
});

export const invitedThreadShell = (
  terms: ReadonlyArray<CaptainTerm>,
  thread: OrchestrationV2ThreadShell,
): OrchestrationV2ThreadShell => ({
  ...pick(thread, [
    ...SHARED_THREAD_FIELDS,
    "latestRunId",
    "latestRunRequestedAt",
    "latestRunStartedAt",
    "latestRunCompletedAt",
    "latestRunStopRequested",
    "latestRunBackgroundWake",
    "latestRunQuiet",
    "latestRunPermissionDenied",
    "activeRunId",
    "activityRunStartedAt",
    "activityRunStatus",
    "status",
    "lastError",
    "lastErrorClass",
    "lastErrorCode",
    "pendingRuntimeRequest",
    "latestVisibleMessage",
    "latestUserMessageAt",
    "latestUserAuthoredMessageAt",
    "hasActionableProposedPlan",
    "runningSubagentCount",
    "itemCount",
    "visibleItemCount",
  ]),
  ...standsAlone(thread.id),
  pendingBackgroundTasks: [],
  providerInstanceHistory: [],
  // What the captain itself writes, asks and starts is not for them; see `captainView`.
  // Its last message stays the latest one until someone writes again.
  ...(thread.latestVisibleMessage !== null &&
  isDuringCaptain(terms, thread.latestVisibleMessage.updatedAt)
    ? { latestVisibleMessage: null }
    : {}),
  ...(thread.captain == null
    ? {}
    : {
        latestVisibleMessage: null,
        pendingRuntimeRequest: null,
        hasActionableProposedPlan: false,
        runningSubagentCount: 0,
      }),
});

/** The name, and a folder that says nothing but still tells projects apart. */
export const invitedProject = (project: OrchestrationProjectShell): OrchestrationProjectShell => ({
  ...pick(project, ["id", "title", "hasCustomTitle", "createdAt", "updatedAt"]),
  workspaceRoot: `/${project.id}`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
});

const withoutSourceThread = ({ kind }: OrchestrationV2Notification["source"]) =>
  ({ kind }) as OrchestrationV2Notification["source"];

const invitedNotification = (
  notification: OrchestrationV2Notification,
): OrchestrationV2Notification => {
  const { threads: _threads, sourceRunId: _run, source, ...shown } = notification;
  return { ...shown, source: withoutSourceThread(source) };
};

const withoutThreads = (
  context: OrchestrationV2ConversationMessage["context"],
): OrchestrationV2ConversationMessage["context"] =>
  context === undefined
    ? undefined
    : {
        ...context,
        records: context.records.filter(
          (record) =>
            record.kind !== "thread" && record.kind !== "environment" && record.kind !== "response",
        ),
      };

const invitedMessage = (
  message: OrchestrationV2ConversationMessage,
): OrchestrationV2ConversationMessage => {
  const {
    senderThreadId: _sender,
    linkedSender: _linked,
    scheduledTaskId: _task,
    askingProviderThreadId: _asking,
    context,
    notification,
    ...shown
  } = message;
  return {
    ...shown,
    ...(context === undefined ? {} : { context: withoutThreads(context) }),
    ...(notification === undefined ? {} : { notification: invitedNotification(notification) }),
  };
};

const invitedRun = (run: OrchestrationV2Run): OrchestrationV2Run => {
  const { workspacePreparation: _folder, sourcePlanRef: _plan, outputSchema: _, ...shown } = run;
  return shown;
};

const invitedSubagent = (subagent: OrchestrationV2Subagent): OrchestrationV2Subagent => {
  const { remoteChild: _child, remoteResultRunId: _run, ...shown } = subagent;
  return { ...shown, childThreadId: null, nativeTaskRef: null };
};

/** Null for what is between the owner and their agent, or only about other threads. */
export const invitedTurnItem = (item: OrchestrationV2TurnItem): OrchestrationV2TurnItem | null => {
  switch (item.type) {
    case "secret_request":
    case "link_request":
    case "feedback_request":
    case "handoff_request":
    case "thread_created":
    case "fork":
      return null;
    case "user_message": {
      const {
        senderThreadId: _sender,
        linkedSender: _linked,
        scheduledTaskId: _task,
        context,
        ...shown
      } = item;
      return { ...shown, ...(context === undefined ? {} : { context: withoutThreads(context) }) };
    }
    case "notification": {
      const { threads: _threads, sourceRunId: _run, source, ...shown } = item;
      return { ...shown, source: withoutSourceThread(source) };
    }
    case "subagent": {
      const { remoteChild: _child, ...shown } = item;
      return { ...shown, childThreadId: null };
    }
    case "user_input_request": {
      const { answeredBy: _thread, ...shown } = item;
      return shown;
    }
    case "run_interrupt_request": {
      const { stoppedBy: _thread, ...shown } = item;
      return shown;
    }
    case "system_notice": {
      const { mcpSignIn: _server, ...shown } = item;
      return shown;
    }
    default:
      return guestTurnItem(item);
  }
};

const invitedRows = <Row extends { readonly item: OrchestrationV2TurnItem }>(
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> =>
  rows.flatMap((row) => {
    const item = invitedTurnItem(row.item);
    return item === null ? [] : [{ ...row, item }];
  });

const invitedProjection = (
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection => ({
  ...pick(projection, ["attempts", "nodes", "providerTurns", "runtimeRequests", "plans"]),
  thread: invitedThread(projection.thread),
  runs: projection.runs.map(invitedRun),
  subagents: projection.subagents.map(invitedSubagent),
  messages: projection.messages.map(invitedMessage),
  turnItems: projection.turnItems.flatMap((item) => invitedTurnItem(item) ?? []),
  visibleTurnItems: invitedRows(projection.visibleTurnItems),
  providerSessions: [],
  providerThreads: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  updatedAt: projection.updatedAt,
});

const invitedEvent = (event: OrchestrationV2DomainEvent): OrchestrationV2DomainEvent | null => {
  switch (event.type) {
    case "run.created":
    case "run.updated":
      return { ...event, payload: invitedRun(event.payload) };
    case "subagent.updated":
      return { ...event, payload: invitedSubagent(event.payload) };
    case "message.updated":
      return { ...event, payload: invitedMessage(event.payload) };
    case "turn-item.updated": {
      const payload = invitedTurnItem(event.payload);
      return payload === null ? null : { ...event, payload };
    }
    case "run-attempt.created":
    case "run-attempt.updated":
    case "node.updated":
    case "provider-turn.updated":
    case "runtime-request.updated":
    case "plan.updated":
      return event;
    default:
      return "lineage" in event.payload && "projectId" in event.payload
        ? ({ ...event, payload: invitedThread(event.payload) } as OrchestrationV2DomainEvent)
        : null;
  }
};

const invitedStreamItem = (
  item: OrchestrationV2ThreadStreamItem,
): OrchestrationV2ThreadStreamItem | null => {
  if (item.kind === "snapshot") {
    return { ...item, projection: invitedProjection(item.projection) };
  }
  if (item.kind === "synchronized") return item;
  if (item.kind !== "event") return null;
  const event = invitedEvent(item.event);
  return event === null ? null : { ...item, event };
};

/**
 * One for each stream, from its snapshot on. Null for an item that is left out. The client's
 * cursor moves on with the next one.
 */
export const makeInvitedStreamFilter = (terms: ReadonlyArray<CaptainTerm>) => {
  const ofCaptain = makeCaptainStreamFilter(terms);
  return (item: OrchestrationV2ThreadStreamItem): OrchestrationV2ThreadStreamItem | null => {
    const shown = ofCaptain(item);
    return shown === null ? null : invitedStreamItem(shown);
  };
};

export const invitedHistoryPage = (
  terms: ReadonlyArray<CaptainTerm>,
  loaded: OrchestrationV2ThreadHistoryPage,
): OrchestrationV2ThreadHistoryPage => {
  const page = captainHistoryPage(terms, loaded);
  return {
    ...pick(page, [
      "snapshotSequence",
      "nextCursor",
      "hasMoreHistory",
      "deferredTurn",
      "detached",
      "hasEarlierUserMessage",
    ]),
    items: invitedRows(page.items),
    ...(page.subagents === undefined ? {} : { subagents: page.subagents.map(invitedSubagent) }),
    ...(page.messages === undefined ? {} : { messages: page.messages.map(invitedMessage) }),
  };
};
