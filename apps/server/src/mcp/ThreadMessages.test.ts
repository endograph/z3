import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { McpInvocationContext } from "./McpInvocationContext.ts";
import { postThreadMessage } from "./ThreadMessages.ts";

function harness(provider = "external") {
  const commands: OrchestrationV2ServerCommand[] = [];
  const run = (text = "Hello from Chief", deliveryId = "delivery-1") =>
    postThreadMessage({ text, deliveryId }).pipe(
      Effect.provideService(McpInvocationContext, {
        environmentId: EnvironmentId.make("test"),
        requestNamespace: "external:test",
        thread: {
          threadId: ThreadId.make("chief"),
          providerInstanceId: ProviderInstanceId.make(provider),
          providerSessionId: "external:test",
        },
        client: undefined,
        capabilities: new Set<never>(),
        issuedAt: 0,
      }),
      Effect.provideService(ThreadManagementService, {
        dispatch: (command: OrchestrationV2ServerCommand) =>
          Effect.sync(() => {
            commands.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
      } as unknown as ThreadManagementService["Service"]),
    );
  return { commands, run };
}

describe("thread_post_message", () => {
  it.effect("dispatches one internal command with ids stable across retries", () =>
    Effect.gen(function* () {
      const h = harness();
      const first = yield* h.run();
      expect(yield* h.run()).toEqual(first);
      expect(h.commands.map((c) => c.type)).toEqual([
        "message.external.post",
        "message.external.post",
      ]);
      expect(h.commands[0]).toEqual(h.commands[1]);
      expect(h.commands[0]).toMatchObject({ threadId: "chief", text: "Hello from Chief" });
      yield* h.run("Hello from Chief", "delivery-2");
      yield* h.run("Different text", "delivery-1");
      expect(new Set(h.commands.map((c) => c.commandId)).size).toBe(3);
    }),
  );

  it.effect("rejects managed provider sessions before dispatch", () =>
    Effect.gen(function* () {
      const h = harness("codex");
      const result = yield* Effect.result(h.run());
      expect(result._tag).toBe("Failure");
      expect(h.commands).toHaveLength(0);
    }),
  );
});
