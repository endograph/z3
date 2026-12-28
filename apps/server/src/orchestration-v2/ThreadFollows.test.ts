import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as FollowedThreadSessions from "./FollowedThreadSessions.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadFollows from "./ThreadFollows.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No agent runs here"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.merge(
  layerDatabase,
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-follows" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const a = ThreadId.make("thread-a");
const b = ThreadId.make("thread-b");

/** Two threads in a personal environment, and what the agent of either reads as a turn starts. */
const setUp = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sql = yield* SqlClient.SqlClient;
  const follows = yield* ThreadFollows.ThreadFollows;
  for (const threadId of [a, b]) {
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
  let entries = 0;
  const addMessage = (
    threadId: ThreadId,
    role: "user" | "assistant",
    text: string,
    runId: string | null = null,
  ) => {
    const id = `message-${(entries += 1)}`;
    const at = `2026-01-01T00:00:${String(entries).padStart(2, "0")}.000Z`;
    return sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
      message_id: MessageId.make(id),
      thread_id: threadId,
      run_id: runId,
      role,
      streaming: 0,
      created_at: at,
      updated_at: at,
      payload_json: JSON.stringify({ text, createdBy: role === "user" ? "user" : "agent" }),
    })}`;
  };
  const addRun = (threadId: ThreadId, runId: string, status: string) =>
    sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: RunId.make(runId),
      thread_id: threadId,
      ordinal: (entries += 1),
      provider: "codex",
      status,
      requested_at: "2026-01-01T00:00:00.000Z",
      payload_json: "{}",
    })}`;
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
  const turn = Effect.fnUntraced(function* (
    threadId: ThreadId,
    text: string,
    guestShare: OrchestrationV2AppThread["guestShare"] = null,
  ) {
    const runtime = yield* sessions.open({
      threadId,
    } as Parameters<typeof sessions.open>[0]);
    yield* runtime.startTurn({
      threadId,
      appThread: { guestShare },
      message: { text },
    } as ProviderAdapter.ProviderAdapterTurnInput);
    return read.at(-1)!;
  });
  return { orchestrator, follows, addMessage, addRun, turn };
});

it.effect("a turn first reads what is new in a followed thread, once", () =>
  Effect.gen(function* () {
    const { follows, addMessage, addRun, turn } = yield* setUp;
    yield* addMessage(b, "user", "Which port?");
    yield* addRun(b, "run-1", "completed");
    yield* addMessage(b, "assistant", "Looking.", "run-1");
    yield* addMessage(b, "assistant", "Port 4000.", "run-1");
    yield* addRun(b, "run-2", "running");
    yield* addMessage(b, "assistant", "Not finished.", "run-2");
    expect(yield* turn(a, "Go on")).toBe("Go on");

    yield* follows.follow({ threadId: a, sourceThreadId: b });
    expect(yield* turn(a, "/compact")).toBe("/compact");
    const told = yield* turn(a, "Go on");
    expect(told).toContain(`- "About thread-b": thread-b`);
    expect(told).toMatch(
      /\[User in "About thread-b"[^\]]*\]\nWhich port\?\n\n\[Agent in [^\]]*\]\nPort 4000\.\n/,
    );
    expect(told).not.toMatch(/Looking|Not finished/);
    expect(told.endsWith("</followed_thread_updates>\n\nGo on")).toBe(true);
    expect(yield* turn(a, "And now?")).toBe("And now?");
    expect(yield* turn(b, "Untouched")).toBe("Untouched");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("threads that follow each other start nothing and never hear themselves", () =>
  Effect.gen(function* () {
    const { orchestrator, follows, addMessage, addRun, turn } = yield* setUp;
    yield* follows.follow({ threadId: a, sourceThreadId: b });
    yield* follows.follow({ threadId: b, sourceThreadId: a });
    yield* addMessage(a, "user", "Asked in A");
    yield* addRun(a, "run-a", "completed");
    yield* addMessage(a, "assistant", "Answered in A", "run-a");
    const before = yield* orchestrator.getThreadProjection(b);
    expect(yield* turn(b, "Next")).toContain("Answered in A");
    // What B was told is no message of B, so it does not come back to A.
    expect(yield* turn(a, "Next")).toBe("Next");
    expect((yield* orchestrator.getThreadProjection(b)).runs).toEqual(before.runs);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("nothing reaches a thread while a guest can read it", () =>
  Effect.gen(function* () {
    const { follows, addMessage, turn } = yield* setUp;
    yield* follows.follow({ threadId: a, sourceThreadId: b });
    yield* addMessage(b, "user", "Between us");
    const share = { expiresAt: "2999-01-01T00:00:00.000Z" } as NonNullable<
      OrchestrationV2AppThread["guestShare"]
    >;
    expect(yield* turn(a, "Guest asks", share)).toBe("Guest asks");
    expect(yield* turn(a, "Link closed")).toContain("Between us");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a follow needs two threads that are here, and ends with either", () =>
  Effect.gen(function* () {
    const { orchestrator, follows } = yield* setUp;
    const follow = { threadId: a, sourceThreadId: b };
    const refused = (sourceThreadId: ThreadId) =>
      Effect.map(Effect.flip(follows.follow({ threadId: a, sourceThreadId })), (e) => e.detail);
    expect(yield* refused(a)).toContain("cannot follow itself");
    expect(yield* refused(ThreadId.make("elsewhere"))).toContain("not in this environment");

    const seen = yield* follows.events.pipe(
      Stream.take(3),
      Stream.runCollect,
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* follows.follow(follow);
    yield* follows.follow(follow);
    expect(yield* follows.all).toEqual([follow]);
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete"),
      threadId: b,
    });
    expect(yield* Fiber.join(seen)).toEqual([
      { type: "snapshot", follows: [] },
      { type: "followed", follow },
      { type: "unfollowed", follow },
    ]);
    expect(yield* follows.all).toEqual([]);
    expect(yield* refused(b)).toContain("not in this environment");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
