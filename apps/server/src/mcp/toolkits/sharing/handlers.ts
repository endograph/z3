import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ExecutionIdentity } from "@t3tools/shared/executionIdentity";
import * as Effect from "effect/Effect";

import * as Multiplayer from "../../../multiplayer/Multiplayer.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ADD_PEOPLE_GUIDE, HOST_GUIDE } from "./guide.ts";
import { SharingToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(SharingToolkit, {
  t3_sharing_read: McpToolAccess.reads(
    Effect.fn("SharingToolkit.read")(function* () {
      const multiplayer = yield* Multiplayer.Multiplayer;
      const account = yield* ExecutionIdentity;
      const people = yield* multiplayer
        .people({
          memberId: MemberId.make(account?.memberId ?? OWNER_MEMBER_ID),
          scopes: AuthStandardClientScopes,
        })
        .pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
          ),
        );
      return {
        shared: people.shared,
        problem: people.problem,
        people: people.members.flatMap(({ name, removed, devices }) =>
          removed ? [] : [{ name, connected: devices > 0 }],
        ),
        guide: people.shared ? ADD_PEOPLE_GUIDE : HOST_GUIDE,
      };
    }),
  ),
});
