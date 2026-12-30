import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const threadId = ThreadId.make("bot-test-thread");
const projectId = ProjectId.make("bot-test-project");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("bot-test-env"),
  requestNamespace: "bot-test-session",
  thread: {
    threadId,
    providerSessionId: "bot-test-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

describe("t3_thread_organize bot actions", () => {
  it.effect("marks and unmarks the calling thread as a bot and migrates legacy group:bots", () => {
    let tags: Array<string> = ["ops", "group:bots", "avatar:emoji:🦊"];
    let autoSettleDisabledAt: string | null = null;
    const dispatched: Array<OrchestrationV2ServerCommand> = [];
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const call = (args: Record<string, unknown>) =>
        server
          .callTool({ name: "t3_thread_organize", arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );

      // mark_bot adds `bot`, clears legacy `group:bots`, preserves other tags, and disables auto-settle.
      const marked = yield* call({ action: "mark_bot" });
      expect(marked.isError).toBe(false);
      expect(tags).toEqual(["ops", "avatar:emoji:🦊", "bot"]);
      expect(autoSettleDisabledAt).not.toBeNull();

      // Re-running mark_bot is a no-op once already marked with auto-settle disabled.
      const before = dispatched.length;
      const again = yield* call({ action: "mark_bot" });
      expect(again.isError).toBe(false);
      expect(again.structuredContent).toEqual({ sequence: 0 });
      expect(dispatched).toHaveLength(before);

      // unmark_bot removes `bot` cleanly.
      const unmarked = yield* call({ action: "unmark_bot" });
      expect(unmarked.isError).toBe(false);
      expect(tags).toEqual(["ops", "avatar:emoji:🦊"]);
      const unmarkedAgain = yield* call({ action: "unmark_bot" });
      expect(unmarkedAgain.structuredContent).toEqual({ sequence: 0 });

      // unmark_bot also clears a legacy `group:bots` tag on an unmigrated thread.
      tags = ["ops", "group:bots"];
      const unmarkedLegacy = yield* call({ action: "unmark_bot" });
      expect(unmarkedLegacy.isError).toBe(false);
      expect(tags).toEqual(["ops"]);
    }).pipe(
      Effect.provide(
        McpHttpServer.layerThreadToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.updateService(ThreadManagement.ThreadManagementService, (threads) => ({
            ...threads,
            getThreadShell: () =>
              Effect.succeed({
                id: threadId,
                projectId,
                providerInstanceId: ProviderInstanceId.make("codex"),
                runtimeMode: "auto",
                interactionMode: "default",
                archivedAt: null,
                activeRunId: RunId.make("active-run"),
                pendingBackgroundTasks: [],
                deletedAt: null,
                autoSettleDisabledAt,
                tags,
              } as never),
            getProjectThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: threadId,
                  projectId,
                  worktreePath: null,
                  runtimeMode: "auto",
                  interactionMode: "default",
                  deletedAt: null,
                  autoSettleDisabledAt,
                  tags,
                },
              } as never),
            dispatch: (command: OrchestrationV2ServerCommand) =>
              Effect.sync(() => {
                dispatched.push(command);
                if (command.type === "thread.tag.set") {
                  tags = command.tagged
                    ? tags.includes(command.tag)
                      ? tags
                      : [...tags, command.tag]
                    : tags.filter((tag) => tag !== command.tag);
                }
                if (command.type === "thread.auto-settle.set") {
                  autoSettleDisabledAt = command.enabled ? null : "2026-12-06T00:00:00.000Z";
                }
                return { sequence: dispatched.length } as never;
              }),
          })),
          Layer.provide(
            McpToolkitSupport.makeMcpTestBaseLayer({
              prefix: "t3-thread-bot-test-",
              providerRegistry: ProviderRegistryMock.layer([]),
            }),
          ),
        ),
      ),
    );
  });
});
