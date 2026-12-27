import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  SharingMcpReadResult,
  SharingMcpRequestInput,
  SharingMcpRequestResult,
} from "@t3tools/contracts/sharingMcp";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as HostHandoff from "../../../multiplayer/HostHandoff.ts";
import * as Multiplayer from "../../../multiplayer/Multiplayer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Multiplayer.Multiplayer,
];

const SharingReadTool = Tool.make("t3_sharing_read", {
  description:
    "Who shares an environment, and open invitations. If nobody does: how to prepare a machine for several people. Call first when the user wants to share an environment, work with someone in T3 Code, or invite them.",
  parameters: Schema.Struct({ environmentId: Schema.optional(OrchestratorMcpEnvironmentTarget) }),
  success: SharingMcpReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read who shares an environment")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SharingRequestTool = Tool.make("t3_sharing_request", {
  description:
    "Ask the user, in a card, to share a machine you prepared (`host`), invite someone (`invite`), or both. With neither, the card manages open invitations. Only the user sees the invitation link. Returns `pending`; the outcome arrives as a message in this thread. Do not wait, poll, or ask for links or codes in chat.",
  parameters: SharingMcpRequestInput,
  success: SharingMcpRequestResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [...dependencies, HostHandoff.HostHandoff, PeerLinkRequests.PeerLinkRequests],
})
  .annotate(Tool.Title, "Ask to share an environment")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true);

export const SharingToolkit = Toolkit.make(SharingReadTool, SharingRequestTool);
