import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ThreadFollowBudget } from "@t3tools/contracts/threadFollows";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import { a, b, c, layerFollowing, setUpFollowing } from "../../testkit/followingThreads.ts";
import { revokeThreadLink } from "../guest/threadLinks.ts";
import { FOLLOW_TURN_STALE_NOTE, FOLLOW_TURN_TEXT } from "./followedUpdates.ts";
import { HIDDEN, makeCaptainWriter } from "../../testkit/captainThread.ts";
import { readCaptainTerms } from "./captainTerms.ts";
import * as ThreadFollows from "./ThreadFollows.ts";

const budgetOf = (follows: ThreadFollows.ThreadFollows["Service"], threadId: ThreadId) =>
  Effect.map(follows.states, ({ budgets }): ThreadFollowBudget | undefined =>
    budgets.find((budget) => budget.threadId === threadId),
  );

it.effect("a turn first reads what is new in a followed thread, once", () =>
  Effect.gen(function* () {
    const { follows, ask, say, answer, turn } = yield* setUpFollowing;
    yield* ask(b, "Which port?");
    yield* say(b, "Looking.");
    yield* answer(b, "Port 4000.");
    yield* ask(b, "Why?");
    yield* say(b, "Not finished.");
    expect(yield* turn(a, "Go on")).toBe("Go on");

    yield* follows.follow({ threadId: a, sourceThreadId: b });
    expect(yield* turn(a, "/compact")).toBe("/compact");
    const told = yield* turn(a, "Go on");
    expect(told).toContain('Thread 1: {"title":"About thread-b","threadId":"thread-b"}');
    expect(told).toMatch(
      /"writer":"person".*"Which port\?".*\n.*"writer":"agent".*"Port 4000\.".*\n.*"Why\?"/,
    );
    expect(told).not.toMatch(/Looking|Not finished/);
    expect(told).toMatch(/<\/followed_threads id="[^"]+">\n\nGo on$/);
    expect(yield* turn(a, "And now?")).toBe("And now?");
    expect(yield* turn(b, "Untouched")).toBe("Untouched");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("of a captain a follower hears what it told its user, not what it wrote", () =>
  Effect.gen(function* () {
    const { follows, ask, answer, turn, wakes, wait, runsOf } = yield* setUpFollowing;
    yield* follows.follow({ threadId: a, sourceThreadId: b }, { act: true });
    yield* ask(b, "Who is on the login bug?");
    yield* answer(b, "Nobody yet.");
    yield* wait(1);
    yield* makeCaptainWriter(b).promote;
    expect(yield* turn(a, "Go on")).toContain("Nobody yet.");

    yield* ask(b, "Start it then");
    const captain = makeCaptainWriter(b, (yield* runsOf(b)).at(-1)!.id);
    yield* captain.tell("first", "Looking into it.");
    yield* captain.tell("second", "A thread works on it now.");
    yield* wait(600);
    expect(yield* wakes(a)).toEqual([]);
    yield* answer(b, `${HIDDEN} thoughts on the worker`);
    yield* wait(600);
    expect(yield* wakes(a)).toHaveLength(1);
    const told = yield* turn(a, "And now?");
    expect(told).toMatch(/Start it then[^]*A thread works on it now\./);
    expect(told).not.toMatch(/HIDDEN|Looking into it/);
    expect(yield* turn(a, "Again")).toBe("Again");

    // A turn in which it tells its user nothing is no news.
    yield* ask(b, "Thanks");
    yield* answer(b, `${HIDDEN} silent end`);
    expect(yield* turn(a, "And?")).not.toContain(HIDDEN);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a follower never hears what a captain hid, however often the thread was one", () =>
  Effect.gen(function* () {
    const { orchestrator, follows, ask, answer, turn, runsOf } = yield* setUpFollowing;
    const sql = yield* SqlClient.SqlClient;
    let changes = 0;
    const setRole = Effect.fnUntraced(function* (threadId: ThreadId, captain: boolean) {
      yield* TestClock.adjust("1 second");
      const commandId = CommandId.make(`role-${(changes += 1)}`);
      yield* orchestrator.dispatch({ type: "thread.captain.set", commandId, threadId, captain });
    });
    const asCaptain = Effect.fnUntraced(function* (name: string) {
      yield* setRole(b, true);
      yield* ask(b, `Asked ${name}`);
      const writer = makeCaptainWriter(b, (yield* runsOf(b)).at(-1)!.id);
      yield* writer.tell(`told-${name}`, `Told ${name}`);
      yield* answer(b, `${HIDDEN} ${name}`);
    });
    yield* ask(b, "Hello");
    yield* answer(b, "Before the role.");
    yield* asCaptain("first");
    const forkedRun = (yield* runsOf(b)).at(-1)!;
    const fork = ThreadId.make("fork-of-captain");
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork"),
      sourceThreadId: b,
      targetThreadId: fork,
      sourcePoint: { type: "run", runId: forkedRun.id },
      createdBy: "user",
      creationSource: "web",
    });
    yield* setRole(b, false);
    yield* ask(b, "And now?");
    yield* answer(b, "Ordinary again.");
    yield* asCaptain("second");
    yield* setRole(b, false);

    yield* follows.follow({ threadId: a, sourceThreadId: b });
    const told = yield* turn(a, "Go on");
    for (const shown of ["Before the role.", "Told first", "Ordinary again.", "Told second"]) {
      expect(told).toContain(shown);
    }
    expect(told).not.toContain(HIDDEN);

    const created = ThreadId.make("created-as-captain");
    const { thread } = yield* orchestrator.getThreadProjection(c);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-captain"),
      createdBy: "user",
      creationSource: "web",
      threadId: created,
      projectId: thread.projectId,
      title: "Captain",
      modelSelection: thread.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      captain: true,
    });
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    yield* setRole(created, false);
    const endedAt = DateTime.formatIso(yield* DateTime.now);
    const terms = yield* readCaptainTerms(sql, [b, c, fork, created]);
    expect(terms.get(b)).toHaveLength(2);
    expect(terms.get(c)).toBeUndefined();
    expect(terms.get(created)).toEqual([{ from: createdAt, until: endedAt }]);

    // The fork was never a captain, and shows what its source said as one.
    const ofFork = yield* orchestrator.getThreadProjection(fork);
    expect(JSON.stringify(ofFork.visibleTurnItems)).toContain("Told first");
    expect(terms.get(fork)).toEqual([
      { from: terms.get(b)![0]!.from, until: DateTime.formatIso(ofFork.thread.createdAt) },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("news starts one turn once the thread is quiet, and is not written into it", () =>
  Effect.gen(function* () {
    const { follows, ask, answer, turn, wakes, wait, answerWake, runsOf } = yield* setUpFollowing;
    yield* ask(b, "Before it followed");
    yield* answer(b, "Old news");
    yield* follows.follow({ threadId: a, sourceThreadId: b }, { act: true });
    yield* wait(600);
    expect(yield* wakes(a)).toEqual([]);

    yield* ask(b, "Which port?");
    yield* wait(600);
    expect(yield* wakes(a)).toEqual([]);
    yield* answer(b, "Port 4000.");
    yield* wait(119);
    expect(yield* wakes(a)).toEqual([]);
    yield* wait(1);
    expect(yield* wakes(a)).toMatchObject([
      { text: FOLLOW_TURN_TEXT, createdBy: "agent", creationSource: "server" },
    ]);
    yield* wait(600);
    const told = yield* answerWake(a, "Noted.");
    expect(told).toMatch(/Old news[^]*Which port\?[^]*Port 4000\./);
    expect(told.endsWith(FOLLOW_TURN_TEXT)).toBe(true);
    yield* wait(600);
    expect(yield* runsOf(a)).toHaveLength(1);

    // The user was first: their turn takes the news, and the one that was due says so.
    yield* ask(b, "And the host?");
    yield* answer(b, "localhost");
    yield* wait(120);
    expect(yield* wakes(a)).toHaveLength(2);
    expect(yield* turn(a, "Mine")).toContain("localhost");
    expect(yield* answerWake(a, "Nothing new.")).toBe(
      `${FOLLOW_TURN_STALE_NOTE}\n\n${FOLLOW_TURN_TEXT}`,
    );
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a reply of a turn a follow started wakes nobody, and still arrives", () =>
  Effect.gen(function* () {
    const { follows, ask, answer, turn, wakes, wait, answerWake } = yield* setUpFollowing;
    yield* follows.follow({ threadId: a, sourceThreadId: b }, { act: true });
    yield* follows.follow({ threadId: b, sourceThreadId: a }, { act: true });
    yield* follows.follow({ threadId: c, sourceThreadId: a }, { act: true });
    yield* ask(b, "Which port?");
    yield* answer(b, "Port 4000.");
    yield* wait(120);
    yield* answerWake(a, "Client updated.");
    yield* wait(3_600);
    expect([yield* wakes(a), yield* wakes(b), yield* wakes(c)].map(({ length }) => length)).toEqual(
      [1, 0, 0],
    );
    expect(yield* turn(c, "Mine")).toContain("Client updated.");

    // What its user asks there is news again.
    yield* ask(a, "Thanks, release it");
    yield* answer(a, "Released.");
    yield* wait(120);
    expect([yield* wakes(b), yield* wakes(c)].map(({ length }) => length)).toEqual([1, 1]);
    expect(yield* answerWake(b, "Good.")).toMatch(/Client updated\.[^]*Released\./);
    yield* wait(3_600);
    expect(yield* wakes(a)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a message the agent of such a turn sends does not carry the wake on", () =>
  Effect.gen(function* () {
    const { orchestrator, follows, ask, answer, wakes, wait, answerWake } = yield* setUpFollowing;
    yield* follows.follow({ threadId: a, sourceThreadId: b }, { act: true });
    yield* follows.follow({ threadId: b, sourceThreadId: c });
    yield* ask(b, "Which port?");
    yield* answer(b, "Port 4000.");
    yield* wait(120);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("sent"),
      messageId: "sent" as never,
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: a,
      threadId: b,
      text: "Are you sure?",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
    });
    yield* answerWake(a, "Asked them.");
    yield* answer(b, "Yes.");
    yield* wait(3_600);
    expect(yield* wakes(a)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a busy, settled, snoozed, archived or shared thread is left alone, and told later", () =>
  Effect.gen(function* () {
    const { orchestrator, follows, ask, answer, wakes, wait } = yield* setUpFollowing;
    yield* follows.follow({ threadId: a, sourceThreadId: b }, { act: true });
    yield* ask(a, "Work on it");
    yield* ask(b, "Which port?");
    yield* answer(b, "Port 4000.");
    yield* wait(600);
    expect(yield* wakes(a)).toEqual([]);
    yield* answer(a, "Done.");

    const change = (type: string, fields: object = {}) =>
      orchestrator.dispatch({
        type,
        commandId: CommandId.make(`${type}:${JSON.stringify(fields)}`),
        threadId: a,
        ...fields,
      } as Parameters<typeof orchestrator.dispatch>[0]);
    const until = DateTime.add(yield* DateTime.now, { hours: 5 });
    for (const [away, back] of [
      [change("thread.archive"), change("thread.unarchive")],
      [change("thread.settle"), change("thread.unsettle", { reason: "user" })],
      [
        change("thread.snooze", { snoozedUntil: DateTime.formatIso(until) }),
        change("thread.unsnooze", { reason: "user" }),
      ],
    ] as const) {
      yield* away;
      yield* wait(600);
      expect(yield* wakes(a)).toEqual([]);
      yield* back;
    }
    yield* wait(1);
    expect(yield* wakes(a)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a small budget leaves messages that did not fit for the next turn", () =>
  Effect.gen(function* () {
    const { follows, ask, answer, wakes, wait, answerWake, turn } = yield* setUpFollowing;
    yield* follows.follow({ threadId: a, sourceThreadId: b }, { act: true });
    yield* follows.setLimits(a, { tokens: 10, turns: 20, quietSeconds: 60 });
    yield* ask(b, "Original question");
    yield* answer(b, "New reply ".repeat(500));
    yield* wait(60);
    expect(yield* wakes(a)).toHaveLength(0);
    expect((yield* budgetOf(follows, a))?.paused).toEqual({ until: null });
    yield* follows.setLimits(a, { tokens: 300, turns: 20, quietSeconds: 60 });
    yield* wait(1);
    expect(yield* wakes(a)).toHaveLength(1);
    const told = yield* answerWake(a, "Read.");
    expect(told).toContain("New reply");
    expect(told).not.toContain("Original question");
    const later = yield* turn(a, "Go");
    expect(later).toContain("Original question");
    expect(later).not.toContain("New reply");
    expect(yield* turn(a, "Again")).toBe("Again");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a used up budget holds turns back until room frees, and keeps the news", () =>
  Effect.gen(function* () {
    const { follows, ask, answer, turn, wakes, wait, answerWake } = yield* setUpFollowing;
    yield* follows.follow({ threadId: a, sourceThreadId: b }, { act: true });
    yield* follows.setLimits(a, { tokens: 50_000, turns: 1, quietSeconds: 60 });
    const talk = Effect.fnUntraced(function* (text: string) {
      yield* ask(b, text);
      yield* answer(b, `Answer to ${text}`);
      yield* wait(60);
    });
    yield* talk("first");
    yield* answerWake(a, "Read.");
    yield* talk("second");
    yield* talk("third");
    expect(yield* wakes(a)).toHaveLength(1);
    const { paused, usedTurns } = (yield* budgetOf(follows, a))!;
    expect(usedTurns).toBe(1);
    expect(paused?.until).toMatch(/^2026-01-02T00:01/);
    yield* wait(24 * 60 * 60);
    expect(yield* wakes(a)).toHaveLength(2);
    expect(yield* answerWake(a, "Read.")).toMatch(/Answer to second[^]*Answer to third/);

    // Tokens hold back too, and a budget below one delivery still lets a cut one through.
    yield* wait(24 * 60 * 60);
    yield* follows.setLimits(a, { tokens: 300, turns: 20, quietSeconds: 60 });
    yield* talk("long ".repeat(2_000));
    const told = yield* answerWake(a, "Read.");
    expect(told.length).toBeLessThan(2_500);
    expect(told).toContain('"cutShort":true');
    yield* talk("fifth");
    expect(yield* wakes(a)).toHaveLength(3);
    expect((yield* budgetOf(follows, a))?.paused).toBeDefined();
    yield* follows.setLimits(a, { tokens: 0, turns: 20, quietSeconds: 60 });
    expect((yield* budgetOf(follows, a))?.paused).toEqual({ until: null });
    yield* follows.setLimits(a, { tokens: 50_000, turns: 20, quietSeconds: 60 });
    yield* wait(1);
    expect(yield* wakes(a)).toHaveLength(4);
    expect((yield* budgetOf(follows, a))?.paused).toBeUndefined();
    yield* answerWake(a, "Read.");

    // One that no news fits in starts nothing and takes nothing.
    yield* follows.setLimits(a, { tokens: 10, turns: 20, quietSeconds: 60 });
    yield* talk("sixth");
    yield* wait(48 * 60 * 60);
    expect(yield* wakes(a)).toHaveLength(4);
    expect((yield* budgetOf(follows, a))?.paused).toEqual({ until: null });
    expect(yield* turn(a, "Mine")).toContain("Answer to sixth");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a follow that does not act only tells, and acts on what comes once it may", () =>
  Effect.gen(function* () {
    const { follows, ask, answer, wakes, wait } = yield* setUpFollowing;
    const follow = { threadId: a, sourceThreadId: b };
    yield* follows.follow(follow);
    yield* follows.follow(follow);
    yield* ask(b, "Quietly");
    yield* answer(b, "Said quietly");
    yield* wait(600);
    yield* follows.follow(follow, { act: true });
    yield* wait(600);
    expect(yield* wakes(a)).toEqual([]);
    yield* ask(b, "Loudly");
    yield* answer(b, "Said loudly");
    yield* wait(120);
    expect(yield* wakes(a)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("nothing reaches a thread while a guest can read it", () =>
  Effect.gen(function* () {
    const { follows, ask, turn } = yield* setUpFollowing;
    yield* follows.follow({ threadId: a, sourceThreadId: b });
    yield* ask(b, "Between us");
    const guestShare = { expiresAt: "2999-01-01T00:00:00.000Z" } as NonNullable<
      OrchestrationV2AppThread["guestShare"]
    >;
    expect(yield* turn(a, "Guest asks", { guestShare })).toBe("Guest asks");

    const sql = yield* SqlClient.SqlClient;
    const day = "2999-01-01T00:00:00.000Z";
    yield* sql`INSERT INTO shared_thread_links (id, thread_id, number, host, created_at, expires_at)
      VALUES ('link', ${a}, 1, 'box.example.com', ${day}, ${day})`;
    expect(yield* turn(a, "Nobody opened it yet")).toBe("Nobody opened it yet");
    yield* revokeThreadLink(sql, "link");
    expect(yield* turn(a, "Link closed")).toContain("Between us");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a budget changes only its own stream and expires without another write", () =>
  Effect.gen(function* () {
    const { follows } = yield* setUpFollowing;
    const follow = { threadId: a, sourceThreadId: b };
    yield* follows.follow(follow, { act: true });
    const graph = yield* Stream.toPull(follows.events({ states: true, changes: true }));
    expect(yield* graph).toEqual([
      { type: "graph", follows: [{ ...follow, status: "active", act: true }] },
    ]);
    const details = yield* Stream.toPull(
      follows.events({ budget: { threadId: a, pauseOnly: false } }),
    );
    const indicator = yield* Stream.toPull(
      follows.events({ budget: { threadId: a, pauseOnly: true } }),
    );
    expect(yield* details).toMatchObject([
      { type: "budget", budget: { threadId: a, usedTurns: 0 } },
    ]);
    expect(yield* indicator).toEqual([{ type: "pause", paused: null }]);
    yield* follows.setLimits(c, { turns: 0, tokens: 0, quietSeconds: 0 });
    yield* follows.setLimits(a, { turns: 1, tokens: 100, quietSeconds: 10 });
    expect(yield* details).toMatchObject([{ type: "budget", budget: { limits: { turns: 1 } } }]);
    yield* follows.recordTurn(a, { through: "2026-01-01T00:00:00.000Z", tokens: 27 });
    const paused = { until: "2026-01-02T00:00:00.000Z" };
    expect(yield* details).toMatchObject([
      { type: "budget", budget: { usedTurns: 1, usedTokens: 27, paused } },
    ]);
    expect(yield* indicator).toEqual([{ type: "pause", paused }]);
    const next = yield* details.pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("24 hours");
    expect(yield* Fiber.join(next)).toMatchObject([
      { type: "budget", budget: { usedTurns: 0, usedTokens: 0 } },
    ]);
    expect(yield* indicator).toEqual([{ type: "pause", paused: null }]);
    yield* follows.follow(follow, { act: false });
    expect(yield* graph).toEqual([
      { type: "updated", follow: { ...follow, act: false, status: "active" } },
    ]);
    yield* follows.unfollow(follow);
    expect(yield* graph).toEqual([{ type: "unfollowed", follow }]);
    const after = follows.events({ budget: { threadId: a, pauseOnly: false } });
    expect(yield* Stream.runCollect(after)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("a follow needs two threads that are here, and ends with either", () =>
  Effect.gen(function* () {
    const { orchestrator, follows } = yield* setUpFollowing;
    const follow = { threadId: a, sourceThreadId: b };
    const refused = (sourceThreadId: ThreadId) =>
      Effect.map(Effect.flip(follows.follow({ threadId: a, sourceThreadId })), (e) => e.detail);
    expect(yield* refused(a)).toContain("cannot follow itself");
    expect(yield* refused(ThreadId.make("elsewhere"))).toContain("not in this environment");

    const seen = yield* follows
      .events({})
      .pipe(Stream.take(3), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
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
    expect((yield* follows.states).follows).toEqual([]);
    expect(yield* refused(b)).toContain("not in this environment");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);

it.effect("follows of the build before stay, start nothing, and can still be written by it", () =>
  Effect.gen(function* () {
    const { ask, answer, turn } = yield* setUpFollowing;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP TABLE thread_follows`;
    yield* sql`CREATE TABLE thread_follows (thread_id TEXT NOT NULL,
      source_thread_id TEXT NOT NULL, PRIMARY KEY (thread_id, source_thread_id))`;
    yield* sql`INSERT INTO thread_follows (thread_id, source_thread_id) VALUES (${a}, ${b})`;
    const again = () =>
      Effect.provide(ThreadFollows.ThreadFollows, Layer.fresh(ThreadFollows.layer));
    const follows = yield* again();
    expect((yield* follows.states).follows).toEqual([
      { threadId: a, sourceThreadId: b, act: false, status: "active" },
    ]);
    // As the earlier build writes one, after going back to it.
    yield* sql`INSERT INTO thread_follows (thread_id, source_thread_id)
      VALUES (${c}, ${b}) ON CONFLICT DO NOTHING RETURNING thread_id`;
    yield* ask(b, "Which port?");
    yield* answer(b, "Port 4000.");
    yield* TestClock.adjust("1 hour");
    expect(yield* (yield* again()).acting).toEqual([]);
    expect(yield* turn(c, "Mine")).toContain("Port 4000.");
  }).pipe(Effect.scoped, Effect.provide(layerFollowing)),
);
