import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("External messages never open a provider session"),
} as ProviderAdapter.ProviderAdapter["Service"];
const database = SqlitePersistence.layerMemory;
const testLayer = Layer.mergeAll(
  database,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(database)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "external-message-post" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: database, runEffectWorker: false },
  ),
);

const setup = Effect.fn(function* (name: string, runStatus: "completed" | "running") {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${name}`),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: name,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const earlier = DateTime.subtract(yield* DateTime.now, { minutes: 5 });
  const runId = RunId.make(`run:${name}`);
  yield* store.apply({
    id: EventId.make(`event:${runId}`),
    type: "run.created",
    threadId,
    occurredAt: earlier,
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status: runStatus,
      requestedAt: earlier,
      startedAt: earlier,
      completedAt: runStatus === "completed" ? earlier : null,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  // The user has already seen everything up to now.
  yield* orchestrator.dispatch({
    type: "thread.visit",
    commandId: CommandId.make(`visit:${name}`),
    threadId,
    visitedAt: DateTime.formatIso(yield* DateTime.now),
  });
  return { orchestrator, store, threadId, runId, earlier };
});

const post = (threadId: ThreadId, key: string, text = "A message from Chief") => ({
  type: "message.external.post" as const,
  commandId: CommandId.make(`external-delivery:${key}`),
  threadId,
  messageId: MessageId.make(`message:external-delivery:${key}`),
  text,
});

it.layer(testLayer)("message.external.post", (it) => {
  it.effect("adds one assistant message, no run, and marks an idle thread unread", () =>
    Effect.gen(function* () {
      const { orchestrator, store, threadId, runId, earlier } = yield* setup("idle", "completed");
      yield* orchestrator.dispatch(post(threadId, "idle"));
      // A retry with the same command replays its receipt.
      yield* orchestrator.dispatch(post(threadId, "idle"));
      const projection = yield* store.getThreadProjection(threadId);
      assert.deepEqual(
        projection.messages.map((m) => [m.role, m.text, m.runId, m.streaming]),
        [["assistant", "A message from Chief", null, false]],
      );
      const items = projection.turnItems.filter((item) => item.type === "assistant_message");
      assert.equal(items.length, 1);
      assert.equal(items[0]!.status, "completed");
      // Sorted after run 1's items (run-less items would sort before every run).
      assert.equal(items[0]!.runId, runId);
      assert.ok(items[0]!.ordinal > 1_000_000);
      assert.equal(projection.runs.length, 1);
      assert.equal(
        DateTime.toEpochMillis(projection.thread.lastVisitedAt!),
        DateTime.toEpochMillis(earlier) - 1,
      );
      assert.ok(
        DateTime.toEpochMillis(projection.thread.updatedAt) >
          DateTime.toEpochMillis(projection.thread.lastVisitedAt!),
      );
    }),
  );

  it.effect("leaves a running thread's status and visit marker alone", () =>
    Effect.gen(function* () {
      const { orchestrator, store, threadId, runId } = yield* setup("busy", "running");
      const before = (yield* store.getThreadProjection(threadId)).thread.lastVisitedAt;
      yield* orchestrator.dispatch(post(threadId, "busy"));
      const projection = yield* store.getThreadProjection(threadId);
      assert.equal(projection.messages.length, 1);
      assert.deepEqual(
        projection.runs.map((run) => [run.id, run.status]),
        [[runId, "running"]],
      );
      assert.equal(
        DateTime.toEpochMillis(projection.thread.lastVisitedAt!),
        DateTime.toEpochMillis(before!),
      );
    }),
  );

  it.effect("posts separate messages for separate deliveries", () =>
    Effect.gen(function* () {
      const { orchestrator, store, threadId } = yield* setup("two", "completed");
      yield* orchestrator.dispatch(post(threadId, "two-a", "first"));
      yield* orchestrator.dispatch(post(threadId, "two-b", "second"));
      const projection = yield* store.getThreadProjection(threadId);
      assert.deepEqual(
        projection.messages.map((m) => m.text),
        ["first", "second"],
      );
    }),
  );
});
