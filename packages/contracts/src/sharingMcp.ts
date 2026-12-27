import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { AssignedAccount, LinuxUser, MemberName } from "./multiplayer.ts";
import { OrchestratorMcpClientRequestId } from "./orchestratorMcp.ts";

export const SharingMcpReadResult = Schema.Struct({
  shared: Schema.Boolean,
  problem: Schema.NullOr(Schema.String).annotate({ description: "Why nobody's work starts." }),
  people: Schema.Array(
    Schema.Struct({
      name: MemberName,
      account: LinuxUser,
      owner: Schema.Boolean,
      problem: Schema.NullOr(Schema.String),
    }),
  ),
  servicesAccount: Schema.NullOr(LinuxUser),
  invitations: Schema.Array(
    Schema.Struct({
      name: MemberName,
      account: LinuxUser,
      status: Schema.Literals(["open", "waiting_for_approval"]),
      expiresAt: IsoDateTime,
    }),
  ).annotate({ description: "Only for the owner's agents." }),
  accountsUsedBefore: Schema.Array(AssignedAccount).annotate({
    description: "Still hold their last holder's files and logins. Never give one to someone else.",
  }),
  guide: Schema.optional(Schema.String).annotate({
    description: "How to prepare a machine to share. Follow it.",
  }),
});
export type SharingMcpReadResult = typeof SharingMcpReadResult.Type;

export const SharingMcpRequestInput = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId).annotate({
    description:
      "With `host`, that machine's id, read on it. Else the shared environment; unset: the user picks.",
  }),
  host: Schema.optional(
    Schema.Struct({
      url: TrimmedNonEmptyString.annotate({
        description: "HTTPS or Tailscale address everyone can open.",
      }),
      ownerName: MemberName,
      ownerAccount: LinuxUser,
      servicesAccount: LinuxUser,
    }),
  ).annotate({
    description: "A separate machine you prepared as `t3_sharing_read` says.",
  }),
  invite: Schema.optional(
    Schema.Struct({
      name: MemberName,
      account: LinuxUser.annotate({ description: "Their own new Linux account." }),
      requiresApproval: Schema.optional(Schema.Boolean).annotate({
        description: "The user compares a code first.",
      }),
    }),
  ),
  reason: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "One sentence for the card.",
  }),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type SharingMcpRequestInput = typeof SharingMcpRequestInput.Type;

export const SharingMcpRequestResult = Schema.Struct({
  status: Schema.Literals(["pending", "done", "declined", "cancelled", "failed"]),
  message: Schema.String,
  /** For a new machine: where on this machine its pairing output goes, unseen. */
  pairingFile: Schema.optional(Schema.String),
});
export type SharingMcpRequestResult = typeof SharingMcpRequestResult.Type;
