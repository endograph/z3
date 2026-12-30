import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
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

const setup = Effect.fn(function* (
  name: string,
  runStatus: "completed" | "running",
  later?: "queued" | "rolled_back",
) {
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
  const created = (
    id: RunId,
    ordinal: number,
    status: typeof runStatus | NonNullable<typeof later>,
  ) => ({
    id: EventId.make(`event:${id}`),
    type: "run.created" as const,
    threadId,
    occurredAt: earlier,
    payload: {
      id,
      threadId,
      ordinal,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${id}`),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: earlier,
      startedAt: status === "queued" ? null : earlier,
      completedAt: status === "completed" || status === "rolled_back" ? earlier : null,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  yield* store.apply(created(runId, 1, runStatus));
  if (later !== undefined) yield* store.apply(created(RunId.make(`later:${name}`), 2, later));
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

const comment = (threadId: ThreadId, key: string) => ({
  type: "thread.comment.post" as const,
  commandId: CommandId.make(`comment:${key}`),
  threadId,
  itemId: TurnItemId.make(`turn-item:comment:${key}`),
  author: "Claude",
  text: "Sam asks whether this covers refunds",
});

it.layer(testLayer)("thread.comment.post", (it) => {
  it.effect("adds an item and nothing else, and marks an idle thread unread", () =>
    Effect.gen(function* () {
      const { orchestrator, store, threadId, runId, earlier } = yield* setup("read", "completed");
      yield* orchestrator.dispatch(comment(threadId, "read"));
      const projection = yield* store.getThreadProjection(threadId);
      assert.deepEqual(projection.messages, []);
      assert.deepEqual(
        projection.runs.map((run) => [run.id, run.status]),
        [[runId, "completed"]],
      );
      const [item, ...others] = projection.turnItems;
      assert.deepEqual(others, []);
      assert.deepInclude(item, {
        type: "notification",
        runId,
        source: { kind: "comment", author: "Claude" },
        summary: "Claude commented",
        detail: "Sam asks whether this covers refunds",
      });
      assert.equal(
        DateTime.toEpochMillis(projection.thread.lastVisitedAt!),
        DateTime.toEpochMillis(earlier) - 1,
      );
    }),
  );

  it.effect("leaves a running thread's run and visit marker alone", () =>
    Effect.gen(function* () {
      const { orchestrator, store, threadId, runId } = yield* setup("working", "running");
      const before = (yield* store.getThreadProjection(threadId)).thread.lastVisitedAt;
      yield* orchestrator.dispatch(comment(threadId, "working"));
      const projection = yield* store.getThreadProjection(threadId);
      assert.deepEqual(projection.messages, []);
      assert.deepEqual(
        projection.runs.map((run) => [run.id, run.status]),
        [[runId, "running"]],
      );
      assert.equal(projection.turnItems.length, 1);
      assert.deepEqual(projection.thread.lastVisitedAt, before);
    }),
  );

  it.effect.each(["queued", "rolled_back"] as const)(
    "stands in the last work its person sees, not in a %s run",
    (later) =>
      Effect.gen(function* () {
        const name = `later-${later}`;
        const { orchestrator, store, threadId, runId } = yield* setup(name, "completed", later);
        yield* orchestrator.dispatch(comment(threadId, name));
        const { turnItems, visibleTurnItems } = yield* store.getThreadProjection(threadId);
        assert.deepEqual(
          turnItems.map((item) => item.runId),
          [runId],
        );
        assert.equal(visibleTurnItems.length, 1);
      }),
  );
});
