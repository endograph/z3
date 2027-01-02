import {
  CommandId,
  EventId,
  MessageId,
  type RunId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EXTERNAL_MESSAGE_ID_PREFIX } from "@t3tools/shared/captain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { captainRoleNotice } from "../src/orchestration-v2/captain.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";

const codex = {
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: ProviderInstanceId.make("codex"),
};

/** In everything a captain's chat hides, so a payload without it lacks all of them. */
export const HIDDEN = "HIDDEN";
/** What the chat shows, in order. */
export const SHOWN = ["Before the role", "Ask of the user", "Told the user", "Posted", "Commented"];

/** Items a captain's thread can hold, written as its provider and T3 would. */
export const makeCaptainWriter = (threadId: ThreadId, runId: RunId | null = null) => {
  let count = 0;
  let ahead = 0;
  const clock = Effect.map(DateTime.now, (now) => DateTime.add(now, { milliseconds: ahead }));
  /** What is written from here on is written later, without waiting for it. */
  const later = Effect.sync(() => void (ahead += 1_000));
  const item = Effect.fnUntraced(function* (id: string, fields: object, at?: DateTime.Utc) {
    const time = at ?? (yield* clock);
    count += 1;
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make(`event:${threadId}:${id}:${count}`),
          type: "turn-item.updated",
          threadId,
          ...codex,
          occurredAt: time,
          payload: {
            id: TurnItemId.make(id),
            threadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1_000 + count,
            title: null,
            status: "completed",
            startedAt: time,
            completedAt: time,
            updatedAt: time,
            ...fields,
          },
        } as OrchestrationV2DomainEvent,
      ],
    });
  });
  const message = Effect.fnUntraced(function* (
    id: string,
    role: "user" | "assistant",
    createdBy: "user" | "agent",
    text: string,
    at?: DateTime.Utc,
  ) {
    const time = at ?? (yield* clock);
    const shared = {
      messageId: MessageId.make(id),
      text,
      createdBy,
      creationSource: role === "user" ? "web" : "provider",
      attachments: [],
    };
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make(`event:${threadId}:${id}:message`),
          type: "message.updated",
          threadId,
          ...codex,
          occurredAt: time,
          payload: {
            ...shared,
            id: shared.messageId,
            threadId,
            runId,
            nodeId: null,
            role,
            streaming: false,
            createdAt: time,
            updatedAt: time,
          },
        } as unknown as OrchestrationV2DomainEvent,
      ],
    });
    yield* item(
      `item:${id}`,
      role === "user"
        ? { ...shared, type: "user_message", inputIntent: "turn_start" }
        : { type: "assistant_message", messageId: shared.messageId, text, streaming: false },
      time,
    );
  });
  /** The captain's own way to speak. Its call carries more than the message. */
  const tell = (id: string, text: string) =>
    item(id, {
      type: "dynamic_tool",
      toolName: "mcp__t3-code__message_user",
      input: { message: text, note: `${HIDDEN} input` },
      output: { sentMessage: text, note: `${HIDDEN} output` },
    });
  /** As `thread.captain.set` records it, without its checks. */
  const setRole = Effect.fnUntraced(function* (captain: boolean) {
    const { thread } = yield* (yield* Orchestrator.OrchestratorV2).getThreadRecords(threadId, []);
    const now = yield* clock;
    count += 1;
    const event = { threadId, ...codex, occurredAt: now };
    const commandId = CommandId.make(`role:${threadId}:${count}`);
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          ...event,
          id: EventId.make(`event:${commandId}`),
          type: "thread.tool-overrides-updated",
          payload: {
            ...thread,
            captain: captain
              ? { promotedAt: DateTime.formatIso(now), status: `${HIDDEN} status` }
              : null,
            captainEndedAt: captain ? null : DateTime.formatIso(now),
            updatedAt: now,
          },
        } as OrchestrationV2DomainEvent,
        {
          ...event,
          id: EventId.make(`event:${commandId}:marker`),
          type: "turn-item.updated",
          payload: captainRoleNotice(
            { type: "thread.captain.set", commandId, threadId, captain },
            now,
          ),
        } as OrchestrationV2DomainEvent,
      ],
    });
  });
  const promote = setRole(true);
  const demote = setRole(false);
  /** Everything after the promotion; `mark` keeps the ids of two calls apart. */
  const work = Effect.fnUntraced(function* (mark: string) {
    yield* message(`${mark}-ask`, "user", "user", "Ask of the user");
    yield* message(`${mark}-note`, "user", "agent", `${HIDDEN} note of an agent`);
    yield* item(`${mark}-thought`, {
      type: "reasoning",
      text: `${HIDDEN} thought`,
      streaming: false,
    });
    yield* item(`${mark}-command`, {
      type: "command_execution",
      input: `echo ${HIDDEN}`,
      output: `${HIDDEN} output`,
    });
    yield* item(`${mark}-tool`, {
      type: "dynamic_tool",
      toolName: "mcp__t3-code__t3_thread_read",
      input: { threadId: `${HIDDEN}-worker` },
      output: { text: `${HIDDEN} report` },
    });
    yield* tell(`${mark}-told`, "Told the user");
    yield* message(`${mark}-reply`, "assistant", "agent", `${HIDDEN} reply`);
    yield* message(`${EXTERNAL_MESSAGE_ID_PREFIX}${mark}`, "assistant", "agent", "Posted");
    yield* item(`${mark}-report`, {
      type: "notification",
      source: { kind: "delegated_task", taskIds: [] },
      outcome: "completed",
      summary: `${HIDDEN} worker finished`,
    });
    yield* item(`${mark}-comment`, {
      type: "notification",
      source: { kind: "comment", author: "Tracker" },
      outcome: "updated",
      summary: "Comment",
      detail: "Commented",
    });
  });
  const before = Effect.gen(function* () {
    const at = DateTime.subtract(yield* clock, { minutes: 1 });
    yield* message("before", "assistant", "agent", "Before the role", at);
  });
  return { later, item, message, tell, promote, demote, work, before };
};
