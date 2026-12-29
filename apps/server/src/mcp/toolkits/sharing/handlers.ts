import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import { CurrentPerson } from "../../../multiplayer/CurrentPerson.ts";
import * as Multiplayer from "../../../multiplayer/Multiplayer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ADD_PEOPLE_GUIDE, HOST_GUIDE } from "./guide.ts";
import { SharingToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(SharingToolkit, {
  t3_sharing_read: McpToolAccess.reads(
    Effect.fn("SharingToolkit.read")(function* () {
      const { client } = yield* McpInvocationContext.McpInvocationContext;
      if (client?.onlyThreads !== undefined) {
        // Others write what it follows, so news waits for its user to accept them. Who, it is not told.
        return { shared: true, people: [], guide: "" };
      }
      const multiplayer = yield* Multiplayer.Multiplayer;
      const person = yield* CurrentPerson;
      const people = yield* multiplayer
        .people({
          memberId: person?.id ?? OWNER_MEMBER_ID,
          scopes: AuthStandardClientScopes,
        })
        .pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
          ),
        );
      return {
        shared: people.shared,
        people: people.members.flatMap(({ name, removed, devices }) =>
          removed ? [] : [{ name, connected: devices > 0 }],
        ),
        // Left out instead of empty, so an agent sees no field to fill in or to follow.
        ...(people.purpose ? { purpose: people.purpose } : {}),
        ...(people.instructions === "" ? {} : { instructions: people.instructions }),
        guide: people.shared ? ADD_PEOPLE_GUIDE : HOST_GUIDE,
      };
    }),
  ),
});
