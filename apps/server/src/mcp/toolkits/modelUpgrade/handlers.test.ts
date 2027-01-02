import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { makeRun, runEvent, threadCreatedEvent } from "../../../../testkit/PersistenceFixtures.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const driver = ProviderDriverKind.make("claudeAgent");
const projectId = ProjectId.make("project:mcp-test");
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "upgrade-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "upgrade-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("upgrade-test"),
  requestNamespace: "client:upgrade-test",
  thread: undefined,
  client: { sessionId: "upgrade-test", label: "Claude Code", access: "full-access" },
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};

const provider = (models: ReadonlyArray<string>): ServerProvider => ({
  instanceId: claude,
  driver,
  enabled: true,
  installed: true,
  version: "2.1.1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  updateRequiredModels: models.includes("claude-opus-5-7")
    ? []
    : [{ slug: "claude-opus-5-7", name: "Claude Opus 5.7", minVersion: "2.1.2" }],
  versionAdvisory: {
    status: "behind_latest",
    currentVersion: "2.1.1",
    latestVersion: "2.1.2",
    updateCommand: "claude update",
    canUpdate: true,
    checkedAt: null,
    message: null,
  },
  slashCommands: [],
  skills: [],
});

const thread = (
  id: string,
  model: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  ...McpToolAccessTestkit.liveThreadShell(ThreadId.make(id), { activeRunId: null }),
  providerInstanceId: claude,
  modelSelection: { instanceId: claude, model },
  ...overrides,
});
const settledAt = DateTime.makeUnsafe("2026-01-02T00:00:00.000Z");
const threads = [
  thread("idle", "claude-opus-5-6"),
  thread("older", "claude-opus-4-8"),
  thread("other-family", "claude-sonnet-5-6"),
  thread("settled", "claude-opus-5-6", { settledAt, settledOverride: "settled" }),
  thread("at-work", "claude-opus-5-6", { activeRunId: RunId.make("run:at-work") }),
];

const setUp = (models: ReadonlyArray<string>) => {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    name: "model-upgrade",
    prefix: "t3-model-upgrade-",
    adapterRegistry: ProviderAdapterRegistry.layerSingle(
      McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId: claude,
        driver,
        model: "claude-opus-5-6",
        cwd: process.cwd(),
        capabilities: CodexProviderCapabilities,
        turns: [],
      }),
    ),
    providerRegistry: ProviderRegistryMock.layer([provider(models)]),
    settings: {
      defaultModelSelection: { instanceId: claude, model: "claude-opus-5-6" },
      projectSettingsOverrides: {
        [projectId]: {
          threadTitleInstructions: "Short",
          defaultModelSelection: { instanceId: claude, model: "claude-opus-5-5" },
        },
      },
    },
  });
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: threads.flatMap((shell) => {
          const created = threadCreatedEvent(
            `seed:${shell.id}`,
            McpToolAccessTestkit.idleThreadProjection(shell).thread,
          );
          if (shell.activeRunId === null) return [created];
          const run = makeRun(shell.id, shell.activeRunId, shell.createdAt, {
            providerInstanceId: claude,
            modelSelection: shell.modelSelection,
            userMessageId: MessageId.make(`message:${shell.id}`),
            status: "running",
            startedAt: null,
          });
          return [created, runEvent(`seed:run:${shell.id}`, "run.created", run)];
        }),
      });
      yield* (yield* ScheduledTaskService.ScheduledTaskService).upsert({
        id: ScheduledTaskId.make("nightly"),
        title: "Nightly",
        prompt: "Look for flaky tests",
        enabled: true,
        schedule: { type: "interval", everyMs: 3_600_000 },
        projectId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: claude, model: "claude-opus-5-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
    }),
  );
  return McpHttpServer.layerModelUpgradeToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(layerSeed.pipe(Layer.provideMerge(layerBase))),
  );
};

const call = Effect.gen(function* () {
  const server = yield* McpServer.McpServer;
  const result = yield* server
    .callTool({ name: "t3_model_upgrade", arguments: { model: "claude-opus-5-7" } })
    .pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
  return result.structuredContent;
});
const state = Effect.gen(function* () {
  const service = yield* ThreadManagement.ThreadManagementService;
  const shells = yield* Effect.forEach(threads, ({ id }) => service.getThreadShell(id));
  const { tasks } = yield* (yield* ScheduledTaskService.ScheduledTaskService).list();
  const settings = yield* (yield* Settings.ServerSettingsService).getSettings;
  return {
    threads: Object.fromEntries(shells.map((shell) => [shell!.id, shell!.modelSelection.model])),
    tasks: tasks.map((task) => [task.modelSelection.model, task.schedule]),
    settings,
  };
});

it.effect("moves open idle threads, scheduled tasks and defaults, and leaves work alone", () =>
  Effect.gen(function* () {
    expect(yield* call).toEqual({
      movedThreads: 2,
      movedScheduledTasks: 1,
      movedDefaults: 2,
      waiting: [{ threadId: "at-work", title: "at-work" }],
      failed: [],
      cannotRun: [],
    });
    const after = yield* state;
    expect(after.threads).toEqual({
      idle: "claude-opus-5-7",
      older: "claude-opus-5-7",
      "other-family": "claude-sonnet-5-6",
      settled: "claude-opus-5-6",
      "at-work": "claude-opus-5-6",
    });
    expect(after.tasks).toEqual([["claude-opus-5-7", { type: "interval", everyMs: 3_600_000 }]]);
    expect(after.settings.defaultModelSelection?.model).toBe("claude-opus-5-7");
    expect(after.settings.projectSettingsOverrides[projectId]).toMatchObject({
      threadTitleInstructions: "Short",
      defaultModelSelection: { model: "claude-opus-5-7" },
    });
    // Safe to repeat, as the agent does for what was still at work.
    expect(yield* call).toMatchObject({
      movedThreads: 0,
      movedScheduledTasks: 0,
      movedDefaults: 0,
    });
  }).pipe(Effect.provide(setUp(["claude-opus-5-6", "claude-opus-5-7"]))),
);

it.effect("changes nothing before the CLI can run the model, and says how to update it", () =>
  Effect.gen(function* () {
    expect(yield* call).toEqual({
      movedThreads: 0,
      movedScheduledTasks: 0,
      movedDefaults: 0,
      waiting: [],
      failed: [],
      cannotRun: [
        {
          instanceId: claude,
          enabled: true,
          installedVersion: "2.1.1",
          needsVersion: "2.1.2",
          updateCommand: "claude update",
        },
      ],
    });
    expect((yield* state).threads).toMatchObject({ idle: "claude-opus-5-6" });
  }).pipe(Effect.provide(setUp(["claude-opus-5-6"]))),
);
