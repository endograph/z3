import { NonNegativeInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadRow = Schema.Struct({ threadId: ThreadId, title: Schema.String });

const ModelUpgradeTool = Tool.make("t3_model_upgrade", {
  description:
    "Move the user's open threads, scheduled tasks and default models from older versions of a model to `model` (same family only), when they ask for that. Threads at work are left alone and returned as `waiting`: tell the user, don't retry. `cannotRun` lists providers that do not offer the model yet.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    model: Schema.String,
  }),
  success: Schema.Struct({
    movedThreads: NonNegativeInt,
    movedScheduledTasks: NonNegativeInt,
    movedDefaults: NonNegativeInt,
    waiting: Schema.Array(ThreadRow),
    failed: Schema.Array(Schema.Struct({ title: Schema.String, reason: Schema.String })),
    cannotRun: Schema.Array(
      Schema.Struct({
        instanceId: ProviderInstanceId,
        enabled: Schema.Boolean,
        installedVersion: Schema.NullOr(Schema.String),
        /** Absent when a newer program would not help, as when the account lacks the model. */
        needsVersion: Schema.optional(Schema.String),
        updateCommand: Schema.optional(Schema.String),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ScheduledTaskService.ScheduledTaskService,
    ProviderRegistry.ProviderRegistry,
    Settings.ServerSettingsService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Move to a new model version")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

export const ModelUpgradeToolkit = Toolkit.make(ModelUpgradeTool);
