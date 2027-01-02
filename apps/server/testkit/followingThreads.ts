import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { CodexProviderCapabilities } from "../src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as FollowedThreadSessions from "../src/orchestration-v2/FollowedThreadSessions.ts";
import * as FollowTurns from "../src/orchestration-v2/FollowTurns.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../src/orchestration-v2/ProviderSessionManager.ts";
import * as ThreadFollows from "../src/orchestration-v2/ThreadFollows.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No agent runs here"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;

/** The orchestrator and its database. Turns stay open until a test ends them; no agent runs. */
export const layerFollowing = Layer.mergeAll(
  layerDatabase,
  NodeCrypto.layer,
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-follows" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { captainsEnabled: true },
    },
  ),
);

export const a = ThreadId.make("thread-a");
export const b = ThreadId.make("thread-b");
export const c = ThreadId.make("thread-c");

/** Three threads, what people and agents do in them, and what the agent of each reads. */
export const setUpFollowing = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 0, 1));
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const follows = yield* ThreadFollows.ThreadFollows;
  let count = 0;
  const next = () => (count += 1);
  for (const threadId of [a, b, c]) {
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      createdBy: "user",
      creationSource: "web",
      threadId,
      projectId: ProjectId.make("project"),
      title: `About ${threadId}`,
      modelSelection: { instanceId, model: "gpt-5.1-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  }
  const runsOf = (threadId: ThreadId) =>
    Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) => runs);

  /** The user writes, which opens a turn. */
  const ask = Effect.fnUntraced(function* (threadId: ThreadId, text: string) {
    yield* TestClock.adjust("1 second");
    const id = `ask-${next()}`;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(id),
      messageId: MessageId.make(id),
      createdBy: "user",
      creationSource: "web",
      threadId,
      text,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
    });
  });
  const say = Effect.fnUntraced(function* (threadId: ThreadId, text: string) {
    yield* TestClock.adjust("1 second");
    const run = (yield* runsOf(threadId)).at(-1)!;
    const now = yield* DateTime.now;
    const id = MessageId.make(`reply-${next()}`);
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:${id}`),
          type: "message.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            id,
            threadId,
            runId: run.id,
            nodeId: null,
            createdBy: "agent",
            creationSource: "provider",
            role: "assistant",
            text,
            attachments: [],
            streaming: false,
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
    });
  });
  /** The agent's last words, and the end of the turn. */
  const answer = Effect.fnUntraced(function* (threadId: ThreadId, text: string) {
    yield* say(threadId, text);
    const run = (yield* runsOf(threadId)).at(-1)!;
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`end-${next()}`),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "completed", completedAt: now },
        },
      ],
    });
  });

  const read: string[] = [];
  const sessions = yield* Effect.provide(
    ProviderSessionManager.ProviderSessionManagerV2,
    // Fresh, because the harness already built this layer over its own sessions.
    Layer.fresh(FollowedThreadSessions.layer).pipe(
      Layer.provide(
        Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
          open: () =>
            Effect.succeed({
              startTurn: ({ message }: ProviderAdapter.ProviderAdapterTurnInput) =>
                Effect.sync(() => void read.push(message.text)),
            }),
        } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      ),
    ),
  );
  /** What the agent reads of a turn that opens with this message. */
  const turn = Effect.fnUntraced(function* (
    threadId: ThreadId,
    text: string,
    options: {
      readonly guestShare?: OrchestrationV2AppThread["guestShare"];
      readonly messageId?: string;
    } = {},
  ) {
    const runtime = yield* sessions.open({ threadId } as Parameters<typeof sessions.open>[0]);
    yield* runtime.startTurn({
      threadId,
      appThread: { guestShare: options.guestShare ?? null },
      message: { text, messageId: options.messageId ?? "message" },
    } as ProviderAdapter.ProviderAdapterTurnInput);
    return read.at(-1)!;
  });

  const turns = yield* Effect.provide(FollowTurns.FollowTurns, FollowTurns.layer);
  /** Turns a follow started in a thread, with what the thread keeps of each. */
  const wakes = (threadId: ThreadId) =>
    Effect.map(orchestrator.getThreadProjection(threadId), ({ messages }) =>
      messages.filter(({ notification }) => notification?.source.kind === "followed_threads"),
    );
  /** Time passes with the reactor looking, until it had the chance to start a turn. */
  const wait = Effect.fnUntraced(function* (seconds: number) {
    yield* TestClock.adjust(`${seconds} seconds`);
    yield* turns.sweep;
  });
  /** The turn a follow started: its agent reads the news and answers. */
  const answerWake = Effect.fnUntraced(function* (threadId: ThreadId, text: string) {
    const opened = (yield* wakes(threadId)).at(-1)!;
    const told = yield* turn(threadId, opened.text, { messageId: opened.id });
    yield* answer(threadId, text);
    return told;
  });
  return { orchestrator, follows, runsOf, ask, say, answer, turn, turns, wakes, wait, answerWake };
});
