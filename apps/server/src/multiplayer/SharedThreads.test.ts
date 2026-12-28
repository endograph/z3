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

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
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
const layerDatabase = SqlitePersistence.layerMemory;
const layerProjections = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provide(layerDatabase),
);
const layerTest = Layer.mergeAll(
  layerProjections,
  // The orchestrator's own: a layer is built once.
  MultiplayerStore.layer.pipe(
    Layer.provide(layerProjections),
    Layer.provide(layerDatabase),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-shared-threads-test-" })),
    Layer.provide(NodeServices.layer),
  ),
  ProviderReplayHarness.layerWithRegistry(
    { name: "shared-threads" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const alice = OWNER_MEMBER_ID;
const bob = MemberId.make("bob");
const conversation = ThreadId.make("conversation");
type WithoutId<Command> = Command extends unknown ? Omit<Command, "commandId"> : never;

/** Alice's conversation in a shared environment, and what either of them does in it. */
const setUp = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const own = yield* SharedThreads.OwnThreads;
  const store = yield* MultiplayerStore.MultiplayerStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.share({ name: "Alice", osUser: "alice" }, "services", {
    environment: null,
    accounts: new Map(),
  });
  yield* store.saveMember({ id: bob, name: "Bob", osUser: "bob", removed: false });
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
  /** What `participation.set` does. */
  const join = Effect.fnUntraced(function* (memberId: MemberId) {
    const { threadId } = yield* own.open(yield* store.memberThread(conversation), memberId, {
      commandId: nextId(),
      creationSource: "web",
    });
    yield* store.setParticipation({ conversationId: conversation, memberId, joined: true });
    return threadId;
  });
  yield* as(alice, {
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    threadId: conversation,
    projectId: ProjectId.make("project"),
    title: "Plan the demo",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  return {
    as,
    write,
    join,
    leave: (memberId: MemberId) =>
      Effect.flatMap(store.memberThread(conversation), (thread) => own.leave(thread, memberId)),
    store,
    thread: projections.getThread,
    refusal: (effect: ReturnType<typeof as>) =>
      Effect.map(Effect.flip(effect), (error) =>
        "cause" in error && error.cause instanceof Error ? error.cause.message : error.message,
      ),
  };
});

it.effect("joining opens a thread of your own, and leaving before you write removes it", () =>
  Effect.gen(function* () {
    const { join, leave, store, thread, write } = yield* setUp;
    yield* write(alice, conversation);
    const first = yield* join(bob);
    expect(first).not.toBe(conversation);
    expect(yield* thread(first)).toMatchObject({ title: "Plan the demo", deletedAt: null });
    expect(yield* join(bob)).toBe(first);

    yield* leave(bob);
    expect((yield* thread(first)).deletedAt).not.toBeNull();
    expect(store.linkedThreads(conversation).map(({ memberId }) => memberId)).toEqual([alice]);
    expect(store.hasJoined(conversation, bob)).toBe(false);

    const second = yield* join(bob);
    expect((yield* thread(second)).deletedAt).toBeNull();
    yield* write(bob, second);
    yield* leave(bob);
    expect((yield* thread(second)).deletedAt).toBeNull();
    expect(yield* join(bob)).toBe(second);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("nobody can half join a conversation whose worktree is still being set up", () =>
  Effect.gen(function* () {
    const { as, join, store } = yield* setUp;
    yield* as(alice, {
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("deferred"),
      threadId: conversation,
      text: "Hello",
      attachments: [],
      dispatchMode: {
        type: "defer_start",
        workspaceStrategy: { type: "worktree", baseRef: "main" },
      },
    });
    const error = yield* Effect.flip(join(bob));
    expect("cause" in error ? String(error.cause) : "").toContain("still being set up");
    expect(store.linkedThreads(conversation).map(({ memberId }) => memberId)).toEqual([alice]);
    expect(store.hasJoined(conversation, bob)).toBe(false);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("settling and snoozing are personal, and archiving is not", () =>
  Effect.gen(function* () {
    const { as, join, refusal, store, thread, write } = yield* setUp;
    yield* write(alice, conversation);
    const settle = { type: "thread.snooze", snoozedUntil: "2999-01-01T00:00:00.000Z" } as const;
    expect(yield* refusal(as(bob, { ...settle, threadId: conversation }))).toContain("Join");

    const own = yield* join(bob);
    // Named by Alice's thread, it still lands in Bob's.
    yield* as(bob, { ...settle, threadId: conversation });
    expect((yield* thread(own)).snoozedUntil).not.toBeNull();
    expect((yield* thread(conversation)).snoozedUntil).toBeNull();

    // What Alice writes leaves it snoozed. What Bob writes wakes it.
    yield* write(alice, conversation);
    expect((yield* thread(own)).snoozedUntil).not.toBeNull();
    yield* write(bob, own);
    expect((yield* thread(own)).snoozedUntil).toBeNull();

    yield* as(alice, { type: "thread.archive", threadId: conversation });
    expect((yield* thread(own)).archivedAt).not.toBeNull();
    expect(store.hasJoined(conversation, bob)).toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("whoever joined before that gave them a thread gets one when they read", () =>
  Effect.gen(function* () {
    const { as, store, thread } = yield* setUp;
    const visit = {
      type: "thread.visit",
      threadId: conversation,
      visitedAt: "2026-01-01T00:00:00.000Z",
    } as const;
    yield* as(bob, visit);
    expect(store.linkedThreads(conversation)).toHaveLength(1);

    yield* store.setParticipation({ conversationId: conversation, memberId: bob, joined: true });
    yield* as(bob, visit);
    const own = store.linkedThreads(conversation).find(({ memberId }) => memberId === bob);
    expect((yield* thread(own!.threadId)).deletedAt).toBeNull();
    expect((yield* thread(conversation)).lastVisitedAt).toBeNull();
  }).pipe(Effect.provide(layerTest)),
);

it.effect("the checkout stays from a second person's first message on", () =>
  Effect.gen(function* () {
    const { as, join, refusal, thread, write } = yield* setUp;
    yield* write(alice, conversation);
    const own = yield* join(bob);
    const move = (worktreePath: string) =>
      as(alice, { type: "thread.metadata.update", threadId: conversation, worktreePath });
    yield* move("/work/moved");
    // Bob's empty thread follows once he writes in it.
    yield* write(bob, own);
    expect((yield* thread(own)).worktreePath).toBe("/work/moved");
    expect(yield* refusal(move("/work/elsewhere"))).toContain("Several people work");
    expect(yield* refusal(as(alice, { type: "thread.delete", threadId: conversation }))).toContain(
      "Archive it instead",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("deleting a conversation nobody else wrote in takes their empty threads along", () =>
  Effect.gen(function* () {
    const { as, join, store, thread, write } = yield* setUp;
    yield* write(alice, conversation);
    const own = yield* join(bob);
    yield* as(alice, { type: "thread.delete", threadId: conversation });
    expect((yield* thread(own)).deletedAt).not.toBeNull();
    expect(store.linkedThreads(conversation).map(({ memberId }) => memberId)).toEqual([alice]);
  }).pipe(Effect.provide(layerTest)),
);
