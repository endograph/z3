import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadTimelineItem,
} from "@t3tools/contracts/orchestratorMcp";
import type { ThreadFollowStatus } from "@t3tools/contracts/threadFollows";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { a, b, layerFollowing, setUpFollowing } from "../../testkit/followingThreads.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as FollowHandlers from "../mcp/toolkits/follow/handlers.ts";
import { FollowToolkit } from "../mcp/toolkits/follow/tools.ts";
import * as LinkedFollows from "./LinkedFollows.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

const here = EnvironmentId.make("here");
const there = EnvironmentId.make("there");
const source = ThreadId.make("source");
const follow = { threadId: a, sourceThreadId: source, sourceEnvironmentId: there };

/** A thread in a linked environment, as its `t3_thread_read` pages it. */
const makeSource = () => {
  const state = {
    title: "API",
    shared: false,
    linked: true,
    /** An older server, which reads from the start where it is not told a position. */
    readsFromStart: false,
    /** Answers instead of a read. */
    failure: undefined as OrchestratorMcpFailure | undefined,
    items: [] as OrchestratorMcpThreadTimelineItem[],
    runs: [] as { runId: RunId; status: OrchestrationV2RunStatus }[],
    calls: [] as string[],
  };
  let count = 0;
  const add = (type: string, text: string, fields: Partial<OrchestratorMcpThreadTimelineItem>) =>
    Effect.map(DateTime.now, (now) => {
      count += 1;
      state.items.push({
        position: state.items.length,
        visibility: "local",
        sourceThreadId: source,
        itemId: TurnItemId.make(`item-${count}`),
        runId: state.runs.at(-1)!.runId,
        messageId: null,
        createdBy: "agent",
        creationSource: "provider",
        type,
        status: "completed",
        title: null,
        text,
        textTruncated: false,
        updatedAt: DateTime.formatIso(now),
        ...fields,
      });
    });
  const ask = (text: string) =>
    Effect.suspend(() => {
      state.runs.push({ runId: RunId.make(`run-${(count += 1)}`), status: "running" });
      return add("user_message", text, { createdBy: "user" });
    });
  const say = (text: string, fields: Partial<OrchestratorMcpThreadTimelineItem> = {}) =>
    add("assistant_message", text, fields);
  const end = (status: OrchestrationV2RunStatus = "completed") =>
    Effect.sync(() => void (state.runs.at(-1)!.status = status));
  const answer = (text: string, fields: Partial<OrchestratorMcpThreadTimelineItem> = {}) =>
    Effect.andThen(say(text, fields), end());

  const read = (input: { afterPosition?: number; limit: number }) => {
    const after = input.afterPosition ?? (state.readsFromStart ? -1 : undefined);
    // Small pages, so catching up takes several.
    const limit = Math.min(input.limit, 10);
    const rest = after === undefined ? state.items : state.items.filter((i) => i.position > after);
    const items = after === undefined ? rest.slice(-limit) : rest.slice(0, limit);
    const active = state.runs.at(-1)?.status === "running" ? state.runs.at(-1)!.runId : null;
    return {
      thread: {
        title: state.title,
        activeRunId: active,
        pendingRequestCount: 0,
        ...(state.shared ? { person: "Bob" } : {}),
      },
      recentRuns: state.runs.toReversed().slice(0, 50),
      items,
      nextPosition: null,
      hasMore: after !== undefined && rest.length > items.length,
    };
  };
  const layerPeer = Layer.mergeAll(
    Layer.succeed(PeerMcpClient.PeerMcpClient, {
      call: (input: { tool: string; arguments: Record<string, unknown> }) =>
        Effect.suspend((): Effect.Effect<unknown, OrchestratorMcpFailure> => {
          state.calls.push(input.tool);
          if (state.failure !== undefined) return Effect.fail(state.failure);
          if (!state.linked) {
            return Effect.fail(
              new OrchestratorMcpFailure({ code: "invalid_request", message: "Not linked." }),
            );
          }
          return Effect.succeed(
            input.tool === "t3_sharing_read"
              ? { shared: state.shared }
              : read(input.arguments as { limit: number }),
          );
        }),
    } as unknown as PeerMcpClient.PeerMcpClient["Service"]),
    Layer.succeed(PeerLinks.PeerLinks, {
      get: () =>
        Effect.sync(() => (state.linked ? Option.some({ label: "Workshop" }) : Option.none())),
    } as unknown as PeerLinks.PeerLinks["Service"]),
    Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(here),
    } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
  );
  return { state, ask, say, end, answer, layerPeer };
};

const setUp = Effect.gen(function* () {
  const following = yield* setUpFollowing;
  const remote = makeSource();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO peer_environment_links
    (environment_id, secret_name, label, urls_json, access, linked_at, expires_at)
    VALUES (${there}, 'test', 'Workshop', '[]', 'read', '2025-01-01', '2027-01-01')`;
  const start = () =>
    Effect.provide(
      LinkedFollows.LinkedFollows,
      Layer.fresh(LinkedFollows.layer).pipe(Layer.provide(remote.layerPeer)),
    );
  const linked = yield* start();
  const statusOf = Effect.map(
    following.follows.states,
    ({ follows }): ThreadFollowStatus | undefined => follows[0]?.status,
  );
  const readLater = (by: LinkedFollows.LinkedFollows["Service"] = linked) =>
    Effect.andThen(TestClock.adjust("10 minutes"), by.sweep);
  /** Read every half minute, as the server does, with the turns that follow from it. */
  const run = Effect.fnUntraced(function* (seconds: number) {
    for (let past = 0; past < seconds; past += 30) {
      yield* TestClock.adjust("30 seconds");
      yield* linked.sweep;
      yield* following.turns.sweep;
    }
  });
  return { ...following, remote, linked, start, statusOf, readLater, run };
});

it.effect("reads a linked thread once, over pages, restarts and time offline", () =>
  Effect.gen(function* () {
    const { remote, linked, start, statusOf, readLater, turn } = yield* setUp;
    yield* remote.ask("Before");
    yield* remote.answer("Old answer");
    yield* linked.set({ ...follow, following: true });
    yield* linked.sweep;
    const first = yield* turn(a, "Go on");
    expect(first).toContain('"environment":"Workshop","environmentId":"there"');
    expect(first).toMatch(/Before[^]*Old answer/);

    yield* remote.ask("Which port?");
    yield* remote.say("Looking.");
    yield* remote.say("Port 40", { status: "running" });
    yield* readLater();
    expect(yield* turn(a, "Go on")).toMatch(/"Which port\?"[^]*Go on$/);
    remote.state.items.pop();
    yield* remote.answer("Port 4000.");
    yield* readLater();
    const reply = yield* turn(a, "Go on");
    expect(reply).toContain("Port 4000.");
    expect(reply).not.toMatch(/Looking|Which port/);

    // Offline while a lot happened, and this server restarted meanwhile.
    remote.state.failure = new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "Workshop did not answer.",
    });
    yield* readLater();
    expect(yield* statusOf).toBe("unreachable");
    for (let index = 0; index < 20; index += 1) {
      yield* remote.ask(`Question ${index}.`);
      yield* remote.answer(`Reply ${index}.`);
    }
    remote.state.failure = undefined;
    const restarted = yield* start();
    yield* restarted.sweep;
    expect(yield* statusOf).toBe("active");
    const missed = yield* turn(a, "Go on");
    for (let index = 0; index < 20; index += 1) {
      expect(missed.split(`"Question ${index}."`)).toHaveLength(2);
      expect(missed.split(`"Reply ${index}."`)).toHaveLength(2);
    }
    yield* readLater(restarted);
    expect(yield* turn(a, "Go on")).toBe("Go on");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("catches up over several pages from the first message or an empty thread", () =>
  Effect.gen(function* () {
    const { remote, linked, readLater, turn } = yield* setUp;
    yield* linked.set({ ...follow, threadId: b, following: true });
    yield* remote.ask("Initial");
    yield* linked.set({ ...follow, following: true });
    expect(yield* turn(a, "Go")).toContain("Initial");
    yield* remote.answer("First answer");
    yield* remote.ask("Next question");
    for (let i = 0; i < 10; i++) yield* remote.say("Progress");
    yield* remote.answer("Second answer");
    yield* readLater();
    const fromFirst = yield* turn(a, "Go");
    expect(fromFirst).not.toContain("Initial");
    expect(fromFirst).toMatch(/First answer[^]*Second answer/);
    expect(yield* turn(b, "Go")).toMatch(/Initial[^]*First answer[^]*Second answer/);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("queued news neither wakes nor reaches a thread after unlinking", () =>
  Effect.gen(function* () {
    const { remote, linked, readLater, wait, wakes, turn, statusOf } = yield* setUp;
    yield* linked.set({ ...follow, following: true });
    yield* remote.ask("New question");
    yield* remote.answer("Answer");
    yield* readLater();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM peer_environment_links WHERE environment_id = ${there}`;
    yield* wait(120);
    expect(yield* wakes(a)).toHaveLength(0);
    expect(yield* turn(a, "Go")).toBe("Go");
    remote.state.failure = new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Unlinked",
    });
    yield* readLater();
    expect(yield* statusOf).toBe("unlinked");
    expect(yield* turn(a, "Go")).toBe("Go");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("an MCP limit request with a source changes only the budget", () =>
  Effect.gen(function* () {
    const { linked, follows } = yield* setUp;
    yield* linked.set({ ...follow, following: true });
    const toolkit = yield* FollowToolkit;
    yield* toolkit
      .handle("t3_thread_follow", {
        ...follow,
        action: "limit",
        budget: { turns: 1 },
      })
      .pipe(
        Stream.unwrap,
        Stream.runDrain,
        Effect.provideService(LinkedFollows.LinkedFollows, linked),
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: here,
          requestNamespace: "client:follow",
          thread: undefined,
          client: { sessionId: "follow", label: "Test", access: "full-access" },
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
        }),
      );
    expect((yield* follows.limits(a)).turns).toBe(1);
    expect(yield* follows.linked).toHaveLength(1);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(layerFollowing, McpToolAccess.HandlersLayer.layer(FollowHandlers.layer)),
    ),
  ),
);

it.effect("a rewound thread repeats nothing and still tells what comes next", () =>
  Effect.gen(function* () {
    const { remote, linked, readLater, turn } = yield* setUp;
    yield* remote.ask("Kept");
    yield* remote.answer("Kept answer");
    yield* linked.set({ ...follow, following: true });
    yield* linked.sweep;
    yield* remote.ask("Taken back");
    yield* remote.answer("Taken back answer");
    yield* readLater();
    yield* turn(a, "Go on");
    remote.state.items.splice(2);
    remote.state.runs.splice(1);
    yield* TestClock.adjust("1 second");
    yield* remote.ask("Instead");
    yield* remote.answer("Instead answer");
    yield* readLater();
    const told = yield* turn(a, "Go on");
    expect(told).toMatch(/Instead"[^]*Instead answer/);
    expect(told).not.toMatch(/Kept|Taken/);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("news there starts a turn here, and a turn a follow started there does not", () =>
  Effect.gen(function* () {
    const { remote, linked, run, wakes, answerWake, turn } = yield* setUp;
    yield* remote.ask("Before");
    yield* remote.answer("Old answer");
    yield* linked.set({ ...follow, following: true, act: true });
    yield* run(600);
    expect(yield* wakes(a)).toEqual([]);
    yield* remote.ask("Which port?");
    yield* run(600);
    expect(yield* wakes(a)).toEqual([]);
    yield* remote.answer("Port 4000.");
    yield* run(180);
    expect(yield* wakes(a)).toMatchObject([
      { notification: { threads: [{ threadId: source, environmentId: there }] } },
    ]);
    expect(yield* answerWake(a, "Noted.")).toContain("Port 4000.");

    remote.state.runs.push({ runId: RunId.make("run-woken"), status: "running" });
    yield* remote.answer("Heard of it too.", { startedByFollow: true });
    yield* run(3_600);
    expect(yield* wakes(a)).toHaveLength(1);
    expect(yield* turn(a, "Mine")).toContain("Heard of it too.");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("news that waits is told only while its source may tell it, and not lost", () =>
  Effect.gen(function* () {
    const { follows, remote, linked, run, readLater, statusOf, turn, wakes, answerWake } =
      yield* setUp;
    const acting = { ...follow, following: true, act: true };
    yield* linked.set(acting);
    const tell = Effect.fnUntraced(function* (text: string) {
      yield* remote.ask(text);
      yield* remote.answer(`Answer to ${text}`);
      yield* readLater();
    });
    const back = Effect.sync(() => {
      remote.state.failure = undefined;
      remote.state.linked = true;
    });
    const fail = (code: OrchestratorMcpFailure["code"]) => {
      remote.state.failure = new OrchestratorMcpFailure({ code, message: "No." });
    };
    for (const [status, leave, comeBack] of [
      ["unlinked", Effect.sync(() => void (remote.state.linked = false)), back],
      [
        "deleted",
        Effect.andThen(
          Effect.sync(() => fail("thread_not_found")),
          readLater(),
        ),
        back,
      ],
      ["waiting", follows.recordShared(there), linked.set({ ...acting, accept: true })],
    ] as const) {
      const before = (yield* wakes(a)).length;
      yield* tell(status);
      yield* leave;
      yield* linked.sweep;
      expect(yield* statusOf).toBe(status);
      yield* run(600);
      expect(yield* wakes(a)).toHaveLength(before);
      expect(yield* turn(a, "Go on")).toBe("Go on");
      yield* comeBack;
      yield* run(600);
      expect(yield* wakes(a)).toHaveLength(before + 1);
      expect(yield* answerWake(a, "Noted.")).toContain(`Answer to ${status}`);
    }

    // A machine that sleeps takes nothing back.
    yield* tell("Which port?");
    fail("orchestration_error");
    yield* readLater();
    expect(yield* statusOf).toBe("unreachable");
    expect(yield* turn(a, "Go on")).toContain("Answer to Which port?");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("nothing is missed, however much a thread had when it was followed", () =>
  Effect.gen(function* () {
    const { remote, linked, readLater, turn } = yield* setUp;
    for (const [had, readsFromStart] of [
      [0, false],
      [1, false],
      [70, true],
    ] as const) {
      Object.assign(remote.state, { items: [], runs: [], readsFromStart });
      for (let index = 0; index < had; index += 1) yield* remote.ask("Before");
      yield* linked.set({ ...follow, following: true });
      yield* readLater();
      yield* turn(a, "Go on");
      for (let index = 0; index < 20; index += 1) {
        yield* remote.ask(`Question ${index}.`);
        yield* remote.answer(`Reply ${index}.`);
      }
      yield* readLater();
      const told = yield* turn(a, "Go on");
      for (let index = 0; index < 20; index += 1) {
        expect(told).toContain(`"Question ${index}."`);
        expect(told).toContain(`"Reply ${index}."`);
      }
      yield* linked.set({ ...follow, following: false });
    }
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a thread others write in is read only once the user accepts", () =>
  Effect.gen(function* () {
    const { follows, remote, linked, run, readLater, statusOf, turn, wakes } = yield* setUp;
    remote.state.shared = true;
    yield* remote.ask("Before");
    yield* remote.answer("Old answer");
    yield* linked.set({ ...follow, following: true });
    expect((yield* follows.states).follows).toMatchObject([
      { status: "waiting", othersWrite: true, title: "API", environment: "Workshop" },
    ]);
    remote.state.calls = [];
    // Asking again, or for more, accepts nothing.
    yield* linked.set({ ...follow, following: true, act: true });
    yield* run(600);
    expect([yield* statusOf, remote.state.calls]).toEqual(["waiting", []]);
    expect(yield* turn(a, "Go on")).toBe("Go on");

    const graph = yield* Stream.toPull(follows.events({ states: true, changes: true }));
    expect(yield* graph).toMatchObject([
      { type: "graph", follows: [{ ...follow, status: "waiting" }] },
    ]);
    // The user read that it only tells, whatever was asked for meanwhile.
    yield* linked.set({ ...follow, following: true, accept: true });
    expect(yield* graph).toMatchObject([
      { type: "updated", follow: { ...follow, status: "active", act: false, othersWrite: true } },
    ]);
    yield* readLater();
    expect(yield* turn(a, "Go on")).toMatch(/"worksFor":"Bob".*Old answer/);

    // That does not cover starting turns, and what is refused changes nothing.
    const refusal = yield* Effect.flip(linked.set({ ...follow, following: true, act: true }));
    expect(refusal.detail).toContain("Only the user can let it start turns");
    yield* linked.set({ ...follow, following: true });
    yield* remote.ask("Which port?");
    yield* remote.answer("Port 4000.");
    yield* run(600);
    expect((yield* follows.states).follows).toMatchObject([{ status: "active", act: false }]);
    expect(yield* wakes(a)).toEqual([]);

    yield* linked.set({ ...follow, following: true, act: true, accept: true });
    yield* linked.set({ ...follow, following: true, act: true });
    yield* remote.ask("And the host?");
    yield* remote.answer("localhost");
    yield* run(180);
    expect(yield* wakes(a)).toHaveLength(1);

    // Less is always allowed, and more needs the user again.
    yield* linked.set({ ...follow, following: true, act: false });
    yield* Effect.flip(linked.set({ ...follow, following: true, act: true }));
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("an environment that comes to be shared waits for the user before it is read on", () =>
  Effect.gen(function* () {
    const { remote, linked, readLater, statusOf, turn } = yield* setUp;
    yield* remote.ask("Mine");
    yield* linked.set({ ...follow, following: true });
    yield* linked.sweep;
    remote.state.shared = true;
    yield* remote.answer("By someone else");
    yield* readLater();
    expect(yield* statusOf).toBe("waiting");
    expect(yield* turn(a, "Go on")).toBe("Go on");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("says that a source is gone or its link ended, and reads on when it is back", () =>
  Effect.gen(function* () {
    const { follows, remote, linked, readLater, statusOf, turn } = yield* setUp;
    yield* linked.set({ ...follow, following: true });
    yield* linked.sweep;
    const failing = (code: OrchestratorMcpFailure["code"]) => {
      remote.state.failure = new OrchestratorMcpFailure({ code, message: "No." });
      return Effect.andThen(readLater(), statusOf);
    };
    expect(yield* failing("thread_not_found")).toBe("deleted");
    expect(yield* failing("capability_denied")).toBe("unlinked");
    expect(yield* failing("orchestration_error")).toBe("unreachable");
    remote.state.linked = false;
    expect(yield* failing("invalid_request")).toBe("unlinked");
    remote.state.linked = true;
    remote.state.failure = undefined;
    yield* remote.ask("Back");
    yield* readLater();
    expect(yield* statusOf).toBe("active");
    expect(yield* turn(a, "Go on")).toContain("Back");

    // Asked less and less while it stays silent.
    remote.state.failure = new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "Silent.",
    });
    remote.state.calls = [];
    const until = (yield* Clock.currentTimeMillis) + 60 * 60_000;
    while ((yield* Clock.currentTimeMillis) < until) {
      yield* TestClock.adjust("5 seconds");
      yield* linked.sweep;
    }
    expect(remote.state.calls.length).toBeLessThan(20);

    yield* linked.set({ ...follow, following: false });
    expect((yield* follows.states).follows).toEqual([]);
    remote.state.linked = false;
    const refusal = yield* Effect.flip(linked.set({ ...follow, threadId: b, following: true }));
    expect(refusal.detail).toContain("not linked");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);
