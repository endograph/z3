// oxlint-disable effecttsgo/node-builtin-import -- Effect has no synchronous digest.
import { CommandId, MessageId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { EXTERNAL_MESSAGE_ID_PREFIX } from "@t3tools/shared/captain";
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";

export class ThreadMessagePostError extends Schema.TaggedError<ThreadMessagePostError>()(
  "ThreadMessagePostError",
  { detail: Schema.String },
) {}

/** Deterministic ids: a retry replays the first command's receipt instead of posting again. */
export const externalDeliveryIds = (threadId: string, deliveryId: string, text: string) => {
  // Content is part of the identity, so a changed payload can never reuse a
  // receipt. A fresh deliveryId intentionally sends the same text again.
  const key = NodeCrypto.createHash("sha256")
    .update(`${threadId.length}:${threadId}${deliveryId.length}:${deliveryId}${text}`)
    .digest("hex");
  return {
    commandId: CommandId.make(`external-delivery:${key}`),
    messageId: MessageId.make(`${EXTERNAL_MESSAGE_ID_PREFIX}${key}`),
  };
};

export const postThreadMessage = Effect.fn("mcp.postThreadMessage")(function* (input: {
  readonly text: string;
  readonly deliveryId: string;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  // Only independently authenticated external clients can originate messages.
  // Managed provider sessions already have their own assistant output channel.
  if (scope.thread === undefined || scope.thread.providerInstanceId !== "external") {
    return yield* new ThreadMessagePostError({
      detail: "Direct messages require external MCP authentication.",
    });
  }
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadId = scope.thread.threadId;
  const ids = externalDeliveryIds(threadId, input.deliveryId, input.text);
  yield* threads
    .dispatch({ type: "message.external.post", threadId, text: input.text, ...ids })
    .pipe(
      Effect.mapError(
        (cause) =>
          new ThreadMessagePostError({
            detail: `Could not post the message (${cause._tag}). A transient failure can be retried with the same text and deliveryId.`,
          }),
      ),
    );
  return { threadId, messageId: ids.messageId };
});

export const ThreadMessagesToolkit = Toolkit.make(
  Tool.make("thread_post_message", {
    description:
      "Post an assistant message directly into the selected T3 thread. Marks the thread unread like finished work when no run is active. Does not create a user message or start a model run. For external MCP clients only. Reuse the same deliveryId AND text when retrying; use a fresh deliveryId for a new message.",
    parameters: Schema.Struct({ text: TrimmedNonEmptyString, deliveryId: TrimmedNonEmptyString }),
    success: Schema.Struct({ threadId: Schema.String, messageId: Schema.String }),
    failure: Schema.Union([ThreadMessagePostError, OrchestratorMcpFailure]),
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    // Upstream's check for tools that act as their thread. External
    // MCP callers are bound to the thread they name, so they still see it.
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);

// Acts as the bound thread; external callers own no run (see threadAccess.ts).
export const layer = McpToolAccess.toLayer(ThreadMessagesToolkit, {
  thread_post_message: McpToolAccess.actsAsCaller(postThreadMessage),
});
