import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  modelVersion,
  replacesModel,
  selectionOnModel,
  settingsOnModel,
} from "@t3tools/shared/modelLineage";
import * as Effect from "effect/Effect";

import { CurrentPerson } from "../../../multiplayer/CurrentPerson.ts";
import * as MultiplayerStore from "../../../multiplayer/MultiplayerStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { dispatchFailure, newCommandId, unavailable } from "../../threadAccess.ts";
import { ModelUpgradeToolkit } from "./tools.ts";

const offered = (provider: ServerProvider, model: string) =>
  provider.enabled ? provider.models.find(({ slug }) => slug === model) : undefined;

const upgrade = Effect.fn("ModelUpgradeToolkit.upgrade")(function* (model: string) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const tasks = yield* ScheduledTaskService.ScheduledTaskService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settingsService = yield* Settings.ServerSettingsService;
  const taskOwners = yield* MultiplayerStore.taskOwners;
  const person = yield* CurrentPerson;
  const ownsSettings = person === undefined || person.id === OWNER_MEMBER_ID;

  let providers = yield* registry.getProviders;
  const isOlder = ({ instanceId, model: from }: ModelSelection) => {
    const driver = providers.find((provider) => provider.instanceId === instanceId)?.driver;
    return driver !== undefined && replacesModel(driver, from, model);
  };
  if (!providers.some(({ driver }) => modelVersion(driver, model) !== null)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `\`${model}\` is not a model with versions that a provider here runs.`,
    });
  }

  const snapshot = yield* threads
    .getShellSnapshot({ location: "active", unsettledOnly: true })
    .pipe(Effect.mapError(unavailable));
  const mine = yield* Effect.filter(
    snapshot.threads.filter(
      (thread) =>
        thread.deletedAt === null &&
        thread.archivedAt === null &&
        isListedThreadLineage(thread.lineage) &&
        isOlder(thread.modelSelection),
    ),
    (thread) => taskOwners.ownsDestination(thread.id),
  );
  const mayManage = yield* taskOwners.access;
  const scheduled = (yield* tasks.list().pipe(Effect.mapError(unavailable))).tasks.filter(
    (task) => mayManage(task.id) && isOlder(task.modelSelection),
  );
  const settings = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));

  // The list of models is read again only now and then, and a CLI may have been updated just now.
  const used = new Set([...mine, ...scheduled].map((row) => row.modelSelection.instanceId));
  if (ownsSettings) {
    settingsOnModel(settings, (selection) => {
      if (isOlder(selection)) used.add(selection.instanceId);
      return null;
    });
  }
  const lacking = () =>
    providers.filter(
      (provider) => used.has(provider.instanceId) && offered(provider, model) === undefined,
    );
  for (const { instanceId, enabled } of lacking()) {
    if (enabled) providers = yield* registry.refreshInstance(instanceId);
  }
  const moved = (selection: ModelSelection): ModelSelection | null => {
    if (!isOlder(selection)) return null;
    const provider = providers.find(({ instanceId }) => instanceId === selection.instanceId)!;
    const target = offered(provider, model);
    return target ? selectionOnModel(selection, model, target.capabilities) : null;
  };

  const waiting: Array<{ readonly threadId: ThreadId; readonly title: string }> = [];
  const failed: Array<{ readonly title: string; readonly reason: string }> = [];
  let movedThreads = 0;
  for (const { id, title } of mine) {
    const thread = yield* threads.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
    const modelSelection = thread && moved(thread.modelSelection);
    if (!thread || !modelSelection) continue;
    // A change reaches a running turn at once, and one with work in the background keeps its old CLI.
    if (thread.activeRunId !== null || (thread.pendingBackgroundTasks ?? []).length > 0) {
      // The thread that asks is always at work, and it can only move once it is done.
      if (id !== scope.thread?.threadId) waiting.push({ threadId: id, title });
      continue;
    }
    yield* threads
      .dispatch({
        type: "thread.model-selection.set",
        threadId: id,
        commandId: yield* newCommandId(),
        modelSelection,
      })
      .pipe(
        Effect.mapError(dispatchFailure),
        Effect.match({
          onSuccess: () => void movedThreads++,
          onFailure: ({ message }) => void failed.push({ title, reason: message }),
        }),
      );
  }

  let movedScheduledTasks = 0;
  for (const task of scheduled) {
    const modelSelection = moved(task.modelSelection);
    if (!modelSelection) continue;
    yield* tasks
      .upsert({
        id: task.id,
        requireExisting: true,
        title: task.title,
        prompt: task.prompt,
        enabled: task.enabled,
        schedule: task.schedule,
        projectId: task.projectId,
        threadId: task.threadId,
        ...(task.threadMode === undefined ? {} : { threadMode: task.threadMode }),
        workspaceStrategy: task.workspaceStrategy,
        modelSelection,
        runtimeMode: task.runtimeMode,
        interactionMode: task.interactionMode,
        creationSource: task.creationSource,
      })
      .pipe(
        Effect.match({
          onSuccess: () => void movedScheduledTasks++,
          onFailure: ({ message }) => void failed.push({ title: task.title, reason: message }),
        }),
      );
  }

  const defaults = ownsSettings ? settingsOnModel(settings, moved) : { patch: {}, changed: 0 };
  if (defaults.changed > 0) {
    yield* settingsService.updateSettings(defaults.patch).pipe(
      Effect.mapError(
        ({ message }) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Threads and scheduled tasks were moved, but the default models were not: ${message}`,
          }),
      ),
    );
  }

  return {
    movedThreads,
    movedScheduledTasks,
    movedDefaults: defaults.changed,
    waiting,
    failed,
    cannotRun: lacking().map((provider) => {
      const needs = provider.updateRequiredModels?.find(({ slug }) => slug === model)?.minVersion;
      const command = provider.versionAdvisory?.updateCommand;
      return {
        instanceId: provider.instanceId,
        enabled: provider.enabled,
        installedVersion: provider.installedVersion ?? provider.version,
        ...(needs === undefined ? {} : { needsVersion: needs }),
        ...(command ? { updateCommand: command } : {}),
      };
    }),
  };
});

export const layer = McpToolAccess.toLayer(ModelUpgradeToolkit, {
  t3_model_upgrade: McpToolAccess.writesEnvironment(({ model }) => upgrade(model)),
});
