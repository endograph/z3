import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import {
  MemberId,
  type MultiplayerError,
  OWNER_MEMBER_ID,
  type SharingRequest,
} from "@t3tools/contracts/multiplayer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { SharingMcpRequestResult } from "@t3tools/contracts/sharingMcp";
import { ExecutionIdentity } from "@t3tools/shared/executionIdentity";
import * as Effect from "effect/Effect";

import * as HostHandoff from "../../../multiplayer/HostHandoff.ts";
import * as Multiplayer from "../../../multiplayer/Multiplayer.ts";
import { memberSubject } from "../../../multiplayer/MultiplayerStore.ts";
import { encryptedPeerOrigin } from "../../../peer/PeerLinks.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { HOST_GUIDE } from "./guide.ts";
import { SharingToolkit } from "./tools.ts";

const refuse = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });
const failed = Effect.mapError((error: MultiplayerError) =>
  refuse("orchestration_error", error.message),
);

/** What the person this agent works for may see. It answers questions only, so no scope is checked. */
const peopleForCaller = Effect.gen(function* () {
  const multiplayer = yield* Multiplayer.Multiplayer;
  const account = yield* ExecutionIdentity;
  const memberId = MemberId.make(account?.memberId ?? OWNER_MEMBER_ID);
  return yield* multiplayer
    .people({ subject: memberSubject(memberId), scopes: AuthStandardClientScopes })
    .pipe(failed);
});

const DONE_MESSAGE: Record<Exclude<SharingMcpRequestResult["status"], "pending">, string> = {
  done: "The user finished this card. t3_sharing_read there lists who is in.",
  declined: "The user chose not to. Do not ask again.",
  cancelled: "The card closed unanswered, when the thread was stopped or archived.",
  failed: "The user's app could not finish it.",
};

export const layer = McpToolAccess.toLayer(SharingToolkit, {
  t3_sharing_read: McpToolAccess.reads(
    Effect.fn("SharingToolkit.read")(function* () {
      const people = yield* peopleForCaller;
      return {
        shared: people.shared,
        problem: people.problem,
        people: people.members.flatMap((member) =>
          member.removed
            ? []
            : [
                {
                  name: member.name,
                  account: member.osUser,
                  owner: member.id === OWNER_MEMBER_ID,
                  problem: member.problem,
                },
              ],
        ),
        servicesAccount: people.servicesUser,
        invitations: people.invites.map((invite) => ({
          name: invite.name,
          account: invite.osUser,
          status: invite.claim === null ? ("open" as const) : ("waiting_for_approval" as const),
          expiresAt: invite.expiresAt,
        })),
        accountsUsedBefore: people.accounts.filter(
          ({ osUser }) =>
            osUser !== people.servicesUser &&
            !people.members.some((member) => !member.removed && member.osUser === osUser),
        ),
        ...(people.shared ? {} : { guide: HOST_GUIDE }),
      };
    }),
  ),
  // The card changes nothing until the owner acts in it with their own access, so it needs no full
  // access here. Work that a link started, and other people's agents, may not even ask.
  t3_sharing_request: McpToolAccess.writes(
    Effect.fn("SharingToolkit.request")(function* (input) {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const requests = yield* PeerLinkRequests.PeerLinkRequests;
      const handoff = yield* HostHandoff.HostHandoff;
      const people = yield* peopleForCaller;
      if (people.me !== OWNER_MEMBER_ID) {
        return yield* refuse(
          "capability_denied",
          "This environment is shared, and only its owner can invite people or manage who is in.",
        );
      }
      const { host, invite } = input;
      if (host !== undefined) {
        if (people.shared) {
          return yield* refuse(
            "invalid_request",
            "This environment is shared already. Ask from the user's own environment to share another machine, or omit host to invite someone here.",
          );
        }
        if (input.environmentId === undefined) {
          return yield* refuse(
            "invalid_request",
            "Pass environmentId with host: read it on that machine, from http://127.0.0.1:<port>/.well-known/t3/environment.",
          );
        }
        if (input.environmentId === scope.environmentId) {
          return yield* refuse(
            "invalid_request",
            "That is the environment you run in, and it stays the user's alone. Prepare a separate machine as t3_sharing_read says.",
          );
        }
        const accounts = [host.ownerAccount, host.servicesAccount, invite?.account].filter(
          (account) => account !== undefined,
        );
        if (new Set(accounts).size !== accounts.length) {
          return yield* refuse(
            "invalid_request",
            "Each person, and shared services, need a Linux account of their own.",
          );
        }
        // Refused before there is a card that could never be finished.
        yield* Effect.succeed(host.url).pipe(
          Effect.flatMap(encryptedPeerOrigin),
          Effect.mapError(({ message }) => refuse("invalid_request", message)),
        );
      }
      const environmentId =
        input.environmentId ?? (people.shared ? scope.environmentId : undefined);
      const sharing: SharingRequest = {
        ...(environmentId === undefined ? {} : { environmentId }),
        ...(host === undefined
          ? {}
          : {
              host: {
                url: host.url,
                name: host.ownerName,
                osUser: host.ownerAccount,
                servicesUser: host.servicesAccount,
              },
            }),
        ...(invite === undefined
          ? {}
          : {
              invite: {
                name: invite.name,
                osUser: invite.account,
                requiresApproval: invite.requiresApproval ?? false,
              },
            }),
      };
      const card = yield* requests.requestSharing(scope, {
        sharing,
        reason: input.reason ?? "",
        clientRequestId: input.clientRequestId,
      });
      if (card.linkStatus !== "pending") {
        const status = card.linkStatus === "linked" ? "done" : card.linkStatus;
        return { status, message: card.failure ?? DONE_MESSAGE[status] };
      }
      if (host === undefined || environmentId === undefined) {
        return {
          status: "pending" as const,
          message:
            "The card is waiting for the user. Tell them to finish there, and end your turn.",
        };
      }
      return {
        status: "pending" as const,
        pairingFile: yield* handoff.prepare(card.id, { url: host.url, environmentId }).pipe(failed),
        message:
          "Now write the output of `t3 pair --ttl 1h` on that machine into pairingFile without printing it. Then tell the user to finish in the card, and end your turn.",
      };
    }),
    { linkedCallers: { refused: "ask to share environments or invite people" } },
  ),
});
