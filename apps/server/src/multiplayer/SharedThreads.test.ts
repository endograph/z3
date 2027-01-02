import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadFollows from "../orchestration-v2/ThreadFollows.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { runAs } from "./CurrentPerson.ts";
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
const layerDatabase = Layer.effectDiscard(
  Effect.flatMap(SqlClient.SqlClient, MultiplayerStore.recordShared),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const layerProjections = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provide(layerDatabase),
);
const layerTest = Layer.mergeAll(
  layerProjections,
  // The orchestrator's own: a layer is built once.
  MultiplayerStore.layer.pipe(Layer.provide(layerProjections), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "shared-threads" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { captainsEnabled: true },
    },
  ),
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

/** Alice's thread in a commons, and what either of them does in it. */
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
      .pipe(runAs(store.personOf(memberId)));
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

it.effect("a commons from a build without a purpose keeps its texts and can be given one", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP TABLE shared_environment`;
    yield* sql`CREATE TABLE shared_environment (
      id INTEGER PRIMARY KEY CHECK (id = 1), instructions TEXT NOT NULL DEFAULT '')`;
    yield* sql`INSERT INTO shared_environment (id, instructions) VALUES (1, 'Be brief.')`;
    const start = Effect.provide(
      MultiplayerStore.MultiplayerStore,
      Layer.fresh(MultiplayerStore.layer),
    );
    const upgraded = yield* start;
    expect([upgraded.isShared(), upgraded.instructions(), upgraded.purpose()]).toEqual([
      true,
      "Be brief.",
      "",
    ]);
    yield* upgraded.setPurpose("Work on the web shop");
    const restarted = yield* start;
    expect([restarted.instructions(), restarted.purpose()]).toEqual([
      "Be brief.",
      "Work on the web shop",
    ]);
  }).pipe(Effect.provide(Layer.merge(layerProjections, layerDatabase))),
);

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
      as(bob, {
        type: "thread.delegated-from.release",
        threadId: plan,
        parentThreadId: ThreadId.make("parent"),
        environmentId: EnvironmentId.make("peer"),
        sameEnvironment: false,
      }),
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

it.effect("a captain takes over threads of its own person only", () =>
  Effect.gen(function* () {
    const { as, refusal, thread } = yield* setUp;
    const own = ThreadId.make("own");
    yield* as(bob, { ...createPlan, threadId: own });
    for (const [member, threadId] of [
      [alice, plan],
      [bob, own],
    ] as const) {
      const captainId = ThreadId.make(`captain-of-${member}`);
      yield* as(member, { ...createPlan, threadId: captainId, captain: true });
      yield* as(member, {
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make(`start:${member}`),
        threadId: captainId,
        text: "Hello",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const other = threadId === plan ? own : plan;
      const assign = (id: ThreadId) =>
        as(member, {
          type: "thread.captain.assign",
          threadId: id,
          captainThreadId: captainId,
        });
      // Neither their thread to one's own captain, nor one's own thread to theirs.
      expect(yield* refusal(assign(other))).toContain("the person it belongs to");
      expect(
        yield* refusal(
          as(member === alice ? bob : alice, {
            type: "thread.captain.assign",
            threadId: other,
            captainThreadId: captainId,
          }),
        ),
      ).toContain("the person it belongs to");
      expect((yield* thread(other)).lineage.parentThreadId).toBeNull();
      yield* assign(threadId);
      expect((yield* thread(threadId)).lineage.parentThreadId).toBe(captainId);
      yield* as(member, { type: "thread.captain.assign", threadId, captainThreadId: null });
      expect((yield* thread(threadId)).lineage.parentThreadId).toBeNull();
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("nobody can claim a thread that is there already by naming it as new", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const dispatch = (id: string, command: WithoutId<OrchestrationV2ServerCommand>) =>
      orchestrator.dispatch({
        ...command,
        commandId: CommandId.make(id),
      } as OrchestrationV2ServerCommand);
    yield* store.saveMember({ id: bob, name: "Bob", removed: false });
    const asBob = runAs(store.personOf(bob));
    // Made by nobody the server can name.
    yield* dispatch("unowned", createPlan);
    const own = ThreadId.make("own");
    yield* dispatch("own", { ...createPlan, threadId: own }).pipe(asBob);
    const attempts = [
      createPlan,
      { ...createPlan, launchedFrom: { threadId: own } },
      {
        type: "thread.fork",
        createdBy: "user",
        creationSource: "web",
        sourceThreadId: own,
        targetThreadId: plan,
        sourcePoint: { type: "latest_stable" },
        title: "Mine now",
      },
    ] as ReadonlyArray<WithoutId<OrchestrationV2ServerCommand>>;
    for (const [index, command] of attempts.entries()) {
      yield* dispatch(`claim:${index}`, command).pipe(asBob, Effect.ignore);
    }
    expect(store.threadsOf(bob).map(({ threadId }) => threadId)).toEqual([own]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "watching someone else's thread advances only your own read position and never starts work",
  () =>
    Effect.gen(function* () {
      const { store, write, follows, as } = yield* setUp;
      const change = (action: "watch" | "read" | "unwatch", through: number) =>
        store.changeWatch(bob, { type: "thread.watch", threadId: plan, action, through });
      yield* change("watch", 0);
      expect(yield* store.watches(alice)).toEqual([]);
      expect(yield* store.watches(bob)).toEqual([{ threadId: plan, seen: 0 }]);
      expect(yield* follows.all).toEqual([]);
      expect(store.threadsOf(bob)).toEqual([]);
      yield* TestClock.adjust("1 minute");
      yield* write(alice, plan);
      yield* change("read", 90_000);
      yield* change("read", 100);
      expect(yield* store.watches(bob)).toEqual([{ threadId: plan, seen: 60_000 }]);
      yield* change("unwatch", 0);
      yield* change("read", 60_000);
      expect(yield* store.watches(bob)).toEqual([]);
      yield* change("watch", 60_000);
      yield* as(alice, { type: "thread.delete", threadId: plan });
      expect(yield* store.watches(bob)).toEqual([]);
      yield* Effect.flip(change("watch", 0));
    }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps each person's own answer about a new model, and a yes stays a yes", () =>
  Effect.gen(function* () {
    const { store } = yield* setUp;
    const model = "claude-opus-5-7";
    yield* store.answerModelUpgrade(bob, { model, accepted: false });
    expect(yield* store.modelUpgrades(alice)).toEqual([]);
    expect(yield* store.modelUpgrades(bob)).toEqual([{ model, accepted: false }]);
    yield* store.answerModelUpgrade(bob, { model, accepted: true });
    yield* store.answerModelUpgrade(bob, { model, accepted: false });
    expect(yield* store.modelUpgrades(bob)).toEqual([{ model, accepted: true }]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tells agents of a project from Z3's git bridge that its origin is not a forge", () =>
  Effect.gen(function* () {
    const { store } = yield* setUp;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const prompts: string[] = [];
    // What a new agent in the thread is sent for two prompts.
    const promptsOfNewAgent = Effect.gen(function* () {
      const runtime = {
        startTurn: ({ message }: ProviderAdapter.ProviderAdapterTurnInput) =>
          Effect.sync(() => void prompts.push(message.text)),
      } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;
      const sessions = yield* Layer.build(
        // The orchestrator above has its own already, which building would return.
        Layer.fresh(SharedThreads.layerSessions).pipe(
          Layer.provide(
            Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
              open: () => Effect.succeed(runtime),
            } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
          ),
        ),
      );
      const session = yield* Context.get(
        sessions,
        ProviderSessionManager.ProviderSessionManagerV2,
      ).open({ threadId: plan, modelSelection } as Parameters<
        ProviderSessionManager.ProviderSessionManagerV2["Service"]["open"]
      >[0]);
      for (const text of ["First", "Second"])
        yield* session.startTurn({
          threadId: plan,
          appThread: { projectId: ProjectId.make("project") },
          message: { text },
        } as ProviderAdapter.ProviderAdapterTurnInput);
      return prompts.splice(0);
    });

    expect(yield* promptsOfNewAgent).toEqual(["First", "Second"]);
    yield* fs.makeDirectory(path.join(stateDir, "peer-git-hubs", "project.git"), {
      recursive: true,
    });
    expect(yield* promptsOfNewAgent).toEqual([
      `${SharedThreads.HUB_INSTRUCTIONS}\n\nFirst`,
      "Second",
    ]);
    yield* store.setInstructions("Be kind.");
    const [first, second] = yield* promptsOfNewAgent;
    expect(first).toMatch(/Be kind\.[^]*<git_bridge>[^]*First$/);
    expect(second).toBe("Second");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        layerTest,
        layerDatabase,
        NodeCrypto.layer,
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-shared-threads-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
  ),
);
