import { EnvironmentId, NonNegativeInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ThreadFollowLimits, ThreadFollowStatus } from "@t3tools/contracts/threadFollows";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as SharedThreads from "../../../multiplayer/SharedThreads.ts";
import * as ThreadFollows from "../../../orchestration-v2/ThreadFollows.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as LinkedFollows from "../../../peer/LinkedFollows.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const FollowThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  /** Whose thread it is, in a commons. */
  person: Schema.optional(Schema.String),
});

const FollowedThread = Schema.Struct({
  ...FollowThread.fields,
  environmentId: Schema.optional(EnvironmentId),
  environment: Schema.optional(Schema.String),
  /** Absent while it is active. */
  status: Schema.optional(ThreadFollowStatus),
  startsTurns: Schema.Boolean,
});

const Budget = Schema.Struct({
  tokens: Schema.optional(NonNegativeInt),
  turns: Schema.optional(NonNegativeInt),
});

const ThreadFollowTool = Tool.make("t3_thread_follow", {
  description:
    'Make a thread follow another: its agent reads what was asked and answered there since. By default news waits for the thread\'s next turn ("follow it", "keep an eye on it"). `startsTurns: true` lets news start a turn by itself, within a daily budget: only when the user wants work done as soon as news comes ("when the API changes there, update the client"). To switch an existing follow, follow again with the other value. Omit `threadId` for this thread. follow, unfollow: need `sourceThreadId`, and `sourceEnvironmentId` (not `environmentId`) if that is in a linked environment. limit: lower the thread\'s `budget`. list: who it follows and who follows it. join: in a commons (shared environment), get the user\'s own thread beside someone else\'s `sourceThreadId`, in the same worktree; the two follow each other. Work there, since you cannot send to other people\'s threads.',
  parameters: Schema.Struct({
    environmentId: Schema.optional(OrchestratorMcpEnvironmentTarget),
    action: Schema.Literals(["follow", "unfollow", "limit", "list", "join"]),
    threadId: Schema.optional(ThreadId),
    sourceThreadId: Schema.optional(ThreadId),
    sourceEnvironmentId: Schema.optional(EnvironmentId),
    startsTurns: Schema.optional(Schema.Boolean),
    budget: Schema.optional(Budget),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    follows: Schema.Array(FollowedThread),
    followedBy: Schema.Array(FollowThread),
    budget: Schema.optional(
      Schema.Struct({
        ...ThreadFollowLimits.fields,
        usedTokens: NonNegativeInt,
        usedTurns: NonNegativeInt,
        /** Null when only the user can make room. */
        pausedUntil: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
    next: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadFollows.ThreadFollows,
    LinkedFollows.LinkedFollows,
    SharedThreads.SharedThreadJoins,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Follow a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const FollowToolkit = Toolkit.make(ThreadFollowTool);
