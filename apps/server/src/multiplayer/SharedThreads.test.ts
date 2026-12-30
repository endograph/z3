import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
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
    { databaseLayer: layerDatabase, runEffectWorker: false },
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
  yield* as(alice, createPlan);
  return {
    as,
    write,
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
