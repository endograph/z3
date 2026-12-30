import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const MAX_LENGTH = 4_000;

const CommentTool = Tool.make(McpInvocationContext.COMMENT_TOOL, {
  description:
    "Leave a comment in a thread, under your own name. Its person sees it there, and its agent reads it with that person's next message. It starts no work and gets no answer by itself. Only when someone asks you to, and say who asked.",
  parameters: Schema.Struct({
    threadId: ThreadId,
    text: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_LENGTH)),
  }),
  success: Schema.Struct({ threadId: ThreadId }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Comment in a T3 thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.commentersOnly);

export const CommentToolkit = Toolkit.make(CommentTool);
