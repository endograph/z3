import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as Multiplayer from "../../../multiplayer/Multiplayer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const SharingReadTool = Tool.make("t3_sharing_read", {
  description:
    "Who works in a commons: a shared environment on a separate machine, for invited people. If this is not one: how to set one up. Call first when the user wants a commons or to share an environment, work with someone in T3 Code, or invite them.",
  parameters: Schema.Struct({ environmentId: Schema.optional(OrchestratorMcpEnvironmentTarget) }),
  success: Schema.Struct({
    shared: Schema.Boolean,
    people: Schema.Array(Schema.Struct({ name: Schema.String, connected: Schema.Boolean })),
    guide: Schema.String.annotate({ description: "Follow it." }),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Multiplayer.Multiplayer,
  ],
})
  .annotate(Tool.Title, "Read who works in a commons")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const SharingToolkit = Toolkit.make(SharingReadTool);
