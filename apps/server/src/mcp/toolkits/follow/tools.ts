import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as SharedThreads from "../../../multiplayer/SharedThreads.ts";
import * as ThreadFollows from "../../../orchestration-v2/ThreadFollows.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const FollowThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  /** Whose thread it is, in a shared environment. */
  person: Schema.optional(Schema.String),
});

const ThreadFollowTool = Tool.make("t3_thread_follow", {
  description:
    "Make a thread follow another: as each of its turns starts, its agent reads what was asked and answered there since. It never starts a turn. Omit `threadId` for this thread. follow, unfollow: need `sourceThreadId`, in the same environment. list: who it follows and who follows it. join: in a shared environment, get the user's own thread beside someone else's `sourceThreadId`, in the same worktree; the two follow each other. Work there, since you cannot send to other people's threads.",
  parameters: Schema.Struct({
    environmentId: Schema.optional(OrchestratorMcpEnvironmentTarget),
    action: Schema.Literals(["follow", "unfollow", "list", "join"]),
    threadId: Schema.optional(ThreadId),
    sourceThreadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    follows: Schema.Array(FollowThread),
    followedBy: Schema.Array(FollowThread),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadFollows.ThreadFollows,
    SharedThreads.SharedThreadJoins,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Follow a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const FollowToolkit = Toolkit.make(ThreadFollowTool);
