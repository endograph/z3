import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { runAs } from "@t3tools/shared/executionIdentity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadFollows from "../orchestration-v2/ThreadFollows.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import * as SharedThreads from "./SharedThreads.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No agent runs here"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layersOver = (layerDatabase: typeof SqlitePersistence.layerMemory) => {
  const layerProjections = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(layerDatabase),
  );
  const layerStore = MultiplayerStore.layer.pipe(
    Layer.provide(layerProjections),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-shared-threads-test-" })),
    Layer.provide(NodeServices.layer),
    Layer.provide(layerDatabase),
  );
  return {
    layerStore,
    layerTest: Layer.mergeAll(
      layerProjections,
      // The orchestrator's own: a layer is built once.
      layerStore,
      ProviderReplayHarness.layerWithRegistry(
        { name: "shared-threads" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  };
};
const recordShared = Effect.flatMap(SqlClient.SqlClient, MultiplayerStore.recordShared);
const { layerTest } = layersOver(
  Layer.effectDiscard(recordShared).pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
);

const alice = OWNER_MEMBER_ID;
const bob = MemberId.make("bob");
const plan = ThreadId.make("plan");
type WithoutId<Command> = Command extends unknown ? Omit<Command, "commandId"> : never;

const createPlan = {
  type: "thread.create",
  createdBy: "user",
  creationSource: "web",
  threadId: plan,
  projectId: ProjectId.make("project"),
  title: "Plan the demo",
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
} as const satisfies WithoutId<OrchestrationV2ServerCommand>;

/** Alice's thread in a shared environment, and what either of them does in it. */
const setUp = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const joins = yield* SharedThreads.SharedThreadJoins;
  const follows = yield* ThreadFollows.ThreadFollows;
  const store = yield* MultiplayerStore.MultiplayerStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.saveMember({ id: alice, name: "Alice", removed: false });
  yield* store.saveMember({ id: bob, name: "Bob", removed: false });
  let commands = 0;
  const nextId = () => CommandId.make(`command:${(commands += 1)}`);
  const as = (memberId: MemberId, command: WithoutId<OrchestrationV2ServerCommand>) =>
    orchestrator
      .dispatch({ ...command, commandId: nextId() } as OrchestrationV2ServerCommand)
      .pipe(runAs(store.accountOf(memberId)));
  const write = (memberId: MemberId, threadId: ThreadId) =>
    as(memberId, {
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message:${commands}`),
      threadId,
      text: "Hello",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
  const join = (memberId: MemberId) =>
    joins.join(plan, memberId, { createdBy: "user", creationSource: "web" });
  yield* as(alice, createPlan);
  return {
    as,
    write,
    join,
    follows,
    store,
    thread: projections.getThread,
    refusal: (effect: ReturnType<typeof as>) =>
      Effect.map(Effect.flip(effect), (error) =>
        "cause" in error && error.cause instanceof Error ? error.cause.message : error.message,
      ),
  };
});

it.effect("joining opens one thread of your own beside theirs, and the two follow each other", () =>
  Effect.gen(function* () {
    const { as, follows, join, thread } = yield* setUp;
    expect(yield* join(alice)).toBe(plan);

    const own = yield* join(bob);
    expect(yield* thread(own)).toMatchObject({ title: "Plan the demo", worktreePath: null });
    expect(yield* join(bob)).toBe(own);
    expect(yield* follows.all).toEqual([
      { threadId: own, sourceThreadId: plan },
      { threadId: plan, sourceThreadId: own },
    ]);

    // Their thread moved on to another checkout, so a new one starts there.
    yield* as(alice, { type: "thread.metadata.update", threadId: plan, worktreePath: "/work/b" });
    const next = yield* join(bob);
    expect(next).not.toBe(own);
    expect(yield* thread(next)).toMatchObject({ worktreePath: "/work/b" });

    yield* as(bob, { type: "thread.delete", threadId: next });
    expect(yield* join(bob)).not.toBe(next);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("only a thread that follows theirs and is followed back counts as joined", () =>
  Effect.gen(function* () {
    const { as, follows, join, thread } = yield* setUp;
    const [reader, beside, away] = ["reader", "beside", "away"].map((id) => ThreadId.make(id));
    const start = (threadId: ThreadId, worktreePath: string | null = null) =>
      as(bob, { ...createPlan, threadId, title: threadId, worktreePath });
    const followEachOther = (threadId: ThreadId) =>
      Effect.andThen(
        follows.follow({ threadId, sourceThreadId: plan }),
        follows.follow({ threadId: plan, sourceThreadId: threadId }),
      );
    yield* start(reader!);
    yield* follows.follow({ threadId: reader!, sourceThreadId: plan });
    yield* start(away!, "/work/b");
    yield* followEachOther(away!);
    const made = yield* join(bob);
    expect([reader, away]).not.toContain(made);
    expect(yield* thread(reader!)).toMatchObject({ title: "reader", deletedAt: null });
    yield* as(bob, { type: "thread.delete", threadId: made });

    // By hand, and with the one-way follow still first.
    yield* start(beside!);
    yield* followEachOther(beside!);
    expect(yield* join(bob)).toBe(beside);
    yield* follows.unfollow({ threadId: plan, sourceThreadId: beside! });
    expect(yield* join(bob)).not.toBe(beside);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("joining waits for the worktree and leaves nothing behind", () =>
  Effect.gen(function* () {
    const { as, follows, join, store } = yield* setUp;
    yield* as(alice, {
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("deferred"),
      threadId: plan,
      text: "Hello",
      attachments: [],
      dispatchMode: {
        type: "defer_start",
        workspaceStrategy: { type: "worktree", baseRef: "main" },
      },
    });
    expect((yield* Effect.flip(join(bob))).detail).toContain("still being set up");
    expect(store.threadsOf(bob)).toEqual([]);
    expect(yield* follows.all).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("someone else's thread takes no commands, and reading it leaves it unread for them", () =>
  Effect.gen(function* () {
    const { as, join, refusal, thread, write } = yield* setUp;
    const settle = { type: "thread.snooze", snoozedUntil: "2999-01-01T00:00:00.000Z" } as const;
    yield* join(bob);
    for (const command of [
      write(bob, plan),
      as(bob, { ...settle, threadId: plan }),
      as(bob, { type: "thread.archive", threadId: plan }),
      as(bob, { type: "thread.delete", threadId: plan }),
    ]) {
      expect(yield* refusal(command)).toBe(
        "This thread belongs to Alice. Join it to work there in a thread of your own.",
      );
    }
    yield* as(bob, {
      type: "thread.visit",
      threadId: plan,
      visitedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(yield* thread(plan)).toMatchObject({
      snoozedUntil: null,
      archivedAt: null,
      deletedAt: null,
      lastVisitedAt: null,
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("nobody can claim a thread that is there already by naming it as new", () =>
  Effect.gen(function* () {
    const layerDatabase = Layer.succeed(SqlClient.SqlClient, yield* SqlClient.SqlClient);
    const dispatch = Effect.fnUntraced(function* (
      id: string,
      command: WithoutId<OrchestrationV2ServerCommand>,
    ) {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      return yield* orchestrator.dispatch({
        ...command,
        commandId: CommandId.make(id),
      } as OrchestrationV2ServerCommand);
    });
    // Builds before this one could share an environment that was in use.
    yield* dispatch("personal", createPlan).pipe(
      Effect.provide(layersOver(layerDatabase).layerTest),
    );
    yield* TestClock.adjust("1 minute");
    yield* recordShared;
    yield* Effect.gen(function* () {
      const store = yield* MultiplayerStore.MultiplayerStore;
      yield* store.saveMember({ id: bob, name: "Bob", removed: false });
      const unowned = ThreadId.make("unowned");
      yield* dispatch("unowned", { ...createPlan, threadId: unowned });
      const own = ThreadId.make("own");
      const asBob = runAs(store.accountOf(bob));
      yield* dispatch("own", { ...createPlan, threadId: own }).pipe(asBob);
      for (const threadId of [plan, unowned]) {
        const attempts = [
          { ...createPlan, threadId },
          { ...createPlan, threadId, launchedFrom: { threadId: own } },
          {
            type: "thread.fork",
            createdBy: "user",
            creationSource: "web",
            sourceThreadId: own,
            targetThreadId: threadId,
            sourcePoint: { type: "latest_stable" },
            title: "Mine now",
          },
        ] as ReadonlyArray<WithoutId<OrchestrationV2ServerCommand>>;
        for (const [index, command] of attempts.entries()) {
          yield* dispatch(`claim:${threadId}:${index}`, command).pipe(asBob, Effect.ignore);
        }
      }
      expect((yield* store.memberThread(plan)).memberId).toBe(alice);
      expect(store.threadsOf(bob).map(({ threadId }) => threadId)).toEqual([own]);
    }).pipe(Effect.provide(layersOver(layerDatabase).layerTest));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("conversations of an earlier build become threads that follow each other", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { layerStore } = layersOver(Layer.succeed(SqlClient.SqlClient, sql));
    const converted = Effect.gen(function* () {
      const store = yield* MultiplayerStore.MultiplayerStore;
      return {
        threads: store.allThreads().map(({ threadId, memberId }) => [threadId, memberId]),
        follows: yield* sql`SELECT thread_id, source_thread_id FROM thread_follows ORDER BY 1, 2`,
        delivered: yield* sql`SELECT thread_id, message_id FROM thread_follows_delivered`,
      };
    }).pipe(Effect.provide(Layer.fresh(layerStore)));
    for (const [id, deletedAt] of [
      ["a1", null],
      ["b1", null],
      ["c1", "2026-01-01T00:00:00.000Z"],
      ["a2", null],
    ] as const) {
      yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: id,
        project_id: "project",
        title: id,
        default_provider: "codex",
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        deleted_at: deletedAt,
        payload_json: "{}",
      })}`;
    }
    yield* sql`CREATE TABLE multiplayer_threads (
      thread_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, member_id TEXT NOT NULL)`;
    yield* sql`INSERT INTO multiplayer_threads VALUES
      ('a1', 'a1', 'owner'), ('b1', 'a1', 'bob'), ('c1', 'a1', 'carol'), ('a2', 'a2', 'owner')`;
    yield* sql`CREATE TABLE multiplayer_participation (conversation_id TEXT, member_id TEXT)`;
    yield* sql`CREATE TABLE multiplayer_delivered (thread_id TEXT, message_id TEXT)`;
    yield* sql`INSERT INTO multiplayer_delivered VALUES ('b1', 'm1')`;

    const expected = {
      threads: [
        ["a1", "owner"],
        ["b1", "bob"],
        ["c1", "carol"],
        ["a2", "owner"],
      ],
      follows: [
        { thread_id: "a1", source_thread_id: "b1" },
        { thread_id: "b1", source_thread_id: "a1" },
      ],
      delivered: [{ thread_id: "b1", message_id: "m1" }],
    };
    expect(yield* converted).toEqual(expected);
    // Once: an unfollow survives the next start.
    yield* sql`DELETE FROM thread_follows`;
    expect(yield* converted).toEqual({ ...expected, follows: [] });
    // What the earlier build reads if someone goes back to it.
    expect(
      yield* sql`SELECT 1 FROM multiplayer_threads WHERE conversation_id <> thread_id`,
    ).toEqual([]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
