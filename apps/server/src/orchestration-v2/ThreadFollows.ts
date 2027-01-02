import { EnvironmentId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_THREAD_FOLLOW_LIMITS,
  type ThreadFollow,
  type ThreadFollowBudget,
  ThreadFollowError,
  type ThreadFollowLimits,
  type ThreadFollowsEvent,
  type ThreadFollowsSubscribeInput,
  type ThreadFollowState,
  type ThreadFollowStatus,
} from "@t3tools/contracts/threadFollows";
import { MESSAGE_USER_TOOL_NAME, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as MultiplayerStore from "../multiplayer/MultiplayerStore.ts";
import { hasThreadLink, threadLinksTable } from "../guest/threadLinks.ts";
import { duringCaptain, readCaptainTerms } from "./captainTerms.ts";
import * as EventSink from "./EventSink.ts";
import type { FollowedUpdate } from "./followedUpdates.ts";
import { followStartedRuns } from "./followStartedRuns.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const DAY_MS = 24 * 60 * 60_000;
/** Each follow of a linked environment's thread asks that environment all day. */
const LINKED_LIMIT = 50;
/** How many waiting messages of one linked thread keep their text; the rest are counted. */
const KEPT_TEXTS = 60;

const ACCEPTED_TO_TELL =
  'Other people can write there, and the user accepted this follow only for news that waits for the next turn. Only the user can let it start turns, with the switch "Start work on news" in the follow menu of this thread in T3 Code.';

const decodeCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.Unknown])),
);

const isoOf = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

/** Where reading a linked environment's thread got to. */
export interface LinkedFollow {
  readonly follow: Required<ThreadFollow>;
  /** False until the first read is done: what was there already is context and starts nothing. */
  readonly started: boolean;
  readonly cursor: number;
  /** The item at `cursor`, by which a rewound thread is recognized. */
  readonly cursorItem: string | null;
  /** When the newest item read was last changed there, by that machine's clock. */
  readonly seenAt: string;
  readonly othersWrite: boolean;
}
export type LinkedProblem = Extract<ThreadFollowStatus, "unreachable" | "deleted" | "unlinked">;

/** One message read from a linked environment. A reply counts once its run ends. */
export interface LinkedMessage {
  readonly role: "user" | "assistant";
  readonly person: string | null;
  readonly text: string;
  readonly clipped: boolean;
  readonly createdAt: string;
  readonly runId: RunId | null;
  readonly wakes: boolean;
}

export interface LinkedRead {
  readonly title: string;
  readonly environment: string;
  readonly busy: boolean;
  readonly started: boolean;
  readonly cursor: number;
  readonly cursorItem: string | null;
  readonly seenAt: string;
  readonly messages: ReadonlyArray<LinkedMessage>;
  /** Whether a run that has a reply waiting here ended, and how; undefined while it goes on. */
  readonly ended: (runId: RunId) => "replied" | "dropped" | undefined;
}

/** What waits for a thread and may start a turn there. */
export interface FollowNews {
  /** When the newest of it came. */
  readonly at: string;
  /** The thread it came from, and whether its agent still works. Null for a linked one: ask `busy`. */
  readonly sourceThreadId: ThreadId;
  readonly busy: boolean | null;
}

/**
 * Own tables, outside the numbered migrations, so a stock server still opens the database. The
 * first build with follows reads only the first two, so what it does not know stays out of them:
 * linked sources have a table of their own, and `act_since` is a column it never names.
 */
const createTables = Effect.fn("ThreadFollows.createTables")(function* (sql: SqlClient.SqlClient) {
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follows (
    thread_id TEXT NOT NULL, source_thread_id TEXT NOT NULL, PRIMARY KEY (thread_id, source_thread_id))`;
  yield* sql.unsafe(threadLinksTable);
  yield* sql`CREATE INDEX IF NOT EXISTS thread_follows_source_idx ON thread_follows (source_thread_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follows_delivered (
    thread_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY (thread_id, message_id))`;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(thread_follows)`;
  if (!columns.some(({ name }) => name === "act_since")) {
    yield* sql`ALTER TABLE thread_follows ADD COLUMN act_since TEXT`;
  }
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follow_links (
    thread_id TEXT NOT NULL, environment_id TEXT NOT NULL, source_thread_id TEXT NOT NULL,
    act_since TEXT, others_write INTEGER NOT NULL, accepted_at TEXT,
    title TEXT NOT NULL, environment TEXT NOT NULL, problem TEXT, busy INTEGER NOT NULL DEFAULT 0,
    started INTEGER NOT NULL DEFAULT 0, cursor INTEGER NOT NULL DEFAULT -1, cursor_item TEXT,
    seen_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (thread_id, environment_id, source_thread_id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follow_inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL, environment_id TEXT NOT NULL, source_thread_id TEXT NOT NULL,
    run_id TEXT, role TEXT NOT NULL, person TEXT, text TEXT NOT NULL, clipped INTEGER NOT NULL,
    created_at TEXT NOT NULL, received_at TEXT, wakes INTEGER NOT NULL)`;
  yield* sql`CREATE INDEX IF NOT EXISTS thread_follow_inbox_thread_idx
    ON thread_follow_inbox (thread_id, environment_id, source_thread_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follow_limits (
    thread_id TEXT PRIMARY KEY, tokens INTEGER NOT NULL, turns INTEGER NOT NULL,
    quiet_seconds INTEGER NOT NULL)`;
  // Up to when news was already given a turn, so a turn that failed is not tried again for it.
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follow_woken (
    thread_id TEXT PRIMARY KEY, through TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follow_turns (
    thread_id TEXT NOT NULL, at INTEGER NOT NULL, tokens INTEGER NOT NULL)`;
  yield* sql`CREATE INDEX IF NOT EXISTS thread_follow_turns_thread_idx ON thread_follow_turns (thread_id, at)`;
});

/**
 * Which threads follow which, and what waits for each. It starts nothing itself: a follower hears
 * what is new when a turn of its starts, and `FollowTurns` starts one where a follow acts on
 * updates. Callers check whose threads they are.
 */
export class ThreadFollows extends Context.Service<
  ThreadFollows,
  {
    /** The follows between threads of this environment. */
    readonly all: Effect.Effect<ReadonlyArray<ThreadFollow>>;
    /** Every follow, with what the app shows of it. */
    readonly states: Effect.Effect<Extract<ThreadFollowsEvent, { readonly type: "states" }>>;
    /** Whether a guest may read the thread's agent by a link that `guestShare` does not show. */
    readonly hasGuestLink: (threadId: ThreadId) => Effect.Effect<boolean>;
    readonly forThread: (threadId: ThreadId) => Effect.Effect<{
      readonly follows: ReadonlyArray<ThreadFollowState>;
      readonly budget: ThreadFollowBudget | undefined;
    }>;
    /** Left out, `act` is off for a new follow and stays as it is for one that is there. */
    readonly follow: (
      follow: ThreadFollow,
      options?: { readonly act?: boolean | undefined },
    ) => Effect.Effect<void, ThreadFollowError>;
    /**
     * Changes a follow of a linked environment's thread; false when there is none. `accepted` is
     * the user agreeing to a source others write in, with `act` as given. Only a request of the
     * user's own client may pass it: an agent that could would accept for the user what it was told
     * to follow. A source accepted only to be told about fails to act without it.
     */
    readonly updateLinked: (
      follow: Required<ThreadFollow>,
      change: { readonly act?: boolean | undefined; readonly accepted: boolean },
    ) => Effect.Effect<boolean, ThreadFollowError>;
    /** Follows a linked environment's thread, once the caller read it there. */
    readonly followLinked: (
      follow: Required<ThreadFollow>,
      options: {
        readonly act?: boolean | undefined;
        readonly accepted: boolean;
        readonly title: string;
        readonly environment: string;
        readonly othersWrite: boolean;
      },
    ) => Effect.Effect<void, ThreadFollowError>;
    readonly unfollow: (follow: ThreadFollow) => Effect.Effect<void>;
    readonly limits: (threadId: ThreadId) => Effect.Effect<ThreadFollowLimits>;
    readonly setLimits: (threadId: ThreadId, limits: ThreadFollowLimits) => Effect.Effect<void>;
    readonly events: (input: ThreadFollowsSubscribeInput) => Stream.Stream<ThreadFollowsEvent>;
    /** What people asked in the threads this one follows, and how each finished run ended, oldest first. */
    readonly pendingUpdates: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<FollowedUpdate>>;
    readonly markDelivered: (
      threadId: ThreadId,
      updates: ReadonlyArray<FollowedUpdate>,
    ) => Effect.Effect<void>;

    /** The linked follows to read: accepted, or with nothing to accept. */
    readonly linked: Effect.Effect<ReadonlyArray<LinkedFollow>>;
    readonly recordRead: (follow: LinkedFollow["follow"], read: LinkedRead) => Effect.Effect<void>;
    readonly recordProblem: (
      follow: LinkedFollow["follow"],
      problem: LinkedProblem,
    ) => Effect.Effect<void>;
    /** The environment came to be shared, so its follows wait for the user to accept. */
    readonly recordShared: (environmentId: EnvironmentId) => Effect.Effect<void>;

    /** The threads with a follow that acts on updates. While `stamp` stays, `news` stays too. */
    readonly acting: Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly stamp: string }>
    >;
    /** What came since the last turn a follow started, newest first per source. */
    readonly news: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<FollowNews>>;
    /**
     * Whether the budget lets a turn read this many tokens now; null for news that no turn could
     * carry any of. A refusal shows in `states` until a later call is let through or a turn took
     * what waited.
     */
    readonly affords: (threadId: ThreadId, tokens: number | null) => Effect.Effect<boolean>;
    /** The turn was started, or could not be, for the news up to `through`. */
    readonly recordTurn: (
      threadId: ThreadId,
      turn: { readonly through: string; readonly tokens: number | null },
    ) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadFollows") {}

interface LinkRow {
  readonly thread_id: string;
  readonly environment_id: string;
  readonly source_thread_id: string;
  readonly act_since: string | null;
  readonly others_write: number;
  readonly accepted_at: string | null;
  readonly title: string;
  readonly environment: string;
  readonly problem: LinkedProblem | null;
  readonly busy: number;
  readonly started: number;
  readonly cursor: number;
  readonly cursor_item: string | null;
  readonly seen_at: string;
}

const linkedFollowOf = (row: LinkRow): LinkedFollow["follow"] => ({
  threadId: ThreadId.make(row.thread_id),
  sourceThreadId: ThreadId.make(row.source_thread_id),
  sourceEnvironmentId: EnvironmentId.make(row.environment_id),
});
/**
 * Where `status` lets news through; what waits otherwise stays until it does again. Looks for the
 * link itself, since the status names an unlinked one only after the next read.
 */
const delivers = (sql: SqlClient.SqlClient) => sql`(l.others_write = 0 OR l.accepted_at IS NOT NULL)
  AND l.problem IS NOT 'deleted' AND l.problem IS NOT 'unlinked'
  AND EXISTS (SELECT 1 FROM peer_environment_links p WHERE p.environment_id = l.environment_id)`;
const isWaiting = (row: LinkRow) => row.others_write === 1 && row.accepted_at === null;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const personOfThread = yield* MultiplayerStore.personOfThread;
  const localChanges =
    yield* PubSub.unbounded<Extract<ThreadFollowsEvent, { type: "followed" | "unfollowed" }>>();
  const edges =
    yield* PubSub.unbounded<Extract<ThreadFollowsEvent, { type: "updated" | "unfollowed" }>>();
  const budgets = yield* PubSub.unbounded<ThreadId>();
  // Older clients ask for full snapshots; a slow reader only needs the latest one.
  const touched = yield* PubSub.sliding<void>(1);
  const touch = PubSub.publish(touched, undefined).pipe(Effect.asVoid);
  const budgetChanged = (threadId: ThreadId) =>
    PubSub.publish(budgets, threadId).pipe(Effect.andThen(touch));
  const updated = (follow: ThreadFollowState) =>
    PubSub.publish(edges, { type: "updated", follow }).pipe(Effect.andThen(touch));
  const removed = (follow: ThreadFollow) =>
    PubSub.publish(edges, { type: "unfollowed" as const, follow }).pipe(Effect.andThen(touch));
  /** Threads whose next automatic turn does not fit the budget, with the tokens it needs, if known. */
  const held = new Map<ThreadId, number | null>();

  yield* createTables(sql);

  const nowIso = Effect.map(Clock.currentTimeMillis, isoOf);
  const toFollow = (row: { readonly thread_id: string; readonly source_thread_id: string }) => ({
    threadId: ThreadId.make(row.thread_id),
    sourceThreadId: ThreadId.make(row.source_thread_id),
  });
  type LocalRow = { thread_id: string; source_thread_id: string; act_since: string | null };
  const localState = (row: LocalRow): ThreadFollowState => ({
    ...toFollow(row),
    act: row.act_since !== null,
    status: "active",
  });
  const linkedState = (row: LinkRow): ThreadFollowState => ({
    ...linkedFollowOf(row),
    act: row.act_since !== null,
    status: isWaiting(row) ? "waiting" : (row.problem ?? "active"),
    title: row.title,
    environment: row.environment,
    ...(row.others_write === 1 ? { othersWrite: true } : {}),
  });
  const rows = sql<LocalRow>`SELECT thread_id, source_thread_id, act_since FROM thread_follows ORDER BY rowid`;
  const all = rows.pipe(
    Effect.map((follows) => follows.map(toFollow)),
    Effect.orDie,
  );
  const linkRows = sql<LinkRow>`SELECT * FROM thread_follow_links ORDER BY rowid`;
  const isLink = (follow: LinkedFollow["follow"]) => sql`thread_id = ${follow.threadId}
    AND environment_id = ${follow.sourceEnvironmentId} AND source_thread_id = ${follow.sourceThreadId}`;

  const limits = Effect.fn("ThreadFollows.limits")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ tokens: number; turns: number; quiet_seconds: number }>`
      SELECT tokens, turns, quiet_seconds FROM thread_follow_limits WHERE thread_id = ${threadId}`;
    return row === undefined
      ? DEFAULT_THREAD_FOLLOW_LIMITS
      : { tokens: row.tokens, turns: row.turns, quietSeconds: row.quiet_seconds };
  }, Effect.orDie);

  const budgetOf = Effect.fn("ThreadFollows.budgetOf")(function* (
    threadId: ThreadId,
    needed: number | null,
  ) {
    const allowed = yield* limits(threadId);
    const now = yield* Clock.currentTimeMillis;
    const turns = yield* sql<{ at: number; tokens: number }>`
      SELECT at, tokens FROM thread_follow_turns
      WHERE thread_id = ${threadId} AND at > ${now - DAY_MS} ORDER BY at`.pipe(Effect.orDie);
    const usedTokens = turns.reduce((sum, { tokens }) => sum + tokens, 0);
    // A budget below one delivery still lets one through, cut to size.
    const need = Math.min(needed ?? 0, allowed.tokens);
    let tokens = usedTokens;
    let count = turns.length;
    let freedAt: number | undefined;
    const fits = () =>
      needed !== null &&
      allowed.tokens > 0 &&
      allowed.turns > 0 &&
      tokens + need <= allowed.tokens &&
      count < allowed.turns;
    const isPaused = !fits();
    for (const turn of turns) {
      if (fits()) break;
      tokens -= turn.tokens;
      count -= 1;
      freedAt = turn.at + DAY_MS;
    }
    const budget: ThreadFollowBudget = {
      threadId,
      limits: allowed,
      usedTokens,
      usedTurns: turns.length,
      ...(isPaused
        ? { paused: { until: fits() && freedAt !== undefined ? isoOf(freedAt) : null } }
        : {}),
    };
    return { budget, expiresAt: turns[0] ? turns[0].at + DAY_MS : null };
  });
  const currentBudget = (id: ThreadId) =>
    Effect.suspend(() => {
      const needed = held.get(id);
      return budgetOf(id, needed === undefined ? 1 : needed);
    });
  const readBudget = (id: ThreadId) => Effect.map(currentBudget(id), ({ budget }) => budget);
  const graph = Effect.gen(function* () {
    return [...(yield* rows).map(localState), ...(yield* linkRows).map(linkedState)];
  }).pipe(Effect.orDie);
  // Only older clients need a full snapshot with every budget.
  const states: ThreadFollows["Service"]["states"] = Effect.gen(function* () {
    const follows = yield* graph;
    const threadIds = new Set(follows.map(({ threadId }) => threadId));
    return {
      type: "states" as const,
      follows,
      budgets: yield* Effect.forEach(threadIds, readBudget),
    };
  });

  const budgetEvents = (threadId: ThreadId, pauseOnly: boolean) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const live = yield* PubSub.subscribe(budgets);
        const changed = PubSub.take(live).pipe(Effect.repeat({ until: (id) => id === threadId }));
        // The oldest charge can leave the rolling window even when nobody writes.
        return Stream.unfold<number | null | undefined, ThreadFollowsEvent, never, never>(
          undefined,
          (expiresAt) =>
            Effect.gen(function* () {
              if (expiresAt === null) yield* changed;
              else if (expiresAt !== undefined) {
                const remaining = expiresAt - (yield* Clock.currentTimeMillis);
                if (remaining > 0) yield* changed.pipe(Effect.timeoutOption(remaining));
              }
              // An unfollow keeps its old limits for later, but no longer exposes a budget.
              const visible = yield* sql`SELECT 1 FROM thread_follows WHERE thread_id = ${threadId}
              UNION ALL SELECT 1 FROM thread_follow_links WHERE thread_id = ${threadId} LIMIT 1`.pipe(
                Effect.orDie,
              );
              if (visible.length === 0) return undefined;
              const next = yield* currentBudget(threadId);
              const { budget } = next;
              const event: ThreadFollowsEvent = pauseOnly
                ? { type: "pause", paused: budget.paused ?? null }
                : { type: "budget", budget };
              const resume = budget.paused?.until;
              return [
                event,
                pauseOnly ? (resume ? Date.parse(resume) : null) : next.expiresAt,
              ] as const;
            }),
        ).pipe(
          Stream.changesWith(
            (a, b) =>
              a.type === "pause" && b.type === "pause" && a.paused?.until === b.paused?.until,
          ),
        );
      }),
    );

  const forgetDeleted = Effect.fn("ThreadFollows.forgetDeleted")(function* (threadId: ThreadId) {
    const gone = yield* sql<{ thread_id: string; source_thread_id: string }>`
      DELETE FROM thread_follows WHERE thread_id = ${threadId} OR source_thread_id = ${threadId}
      RETURNING thread_id, source_thread_id`;
    yield* sql`DELETE FROM thread_follows_delivered WHERE thread_id = ${threadId}`;
    const linked =
      yield* sql<LinkRow>`DELETE FROM thread_follow_links WHERE thread_id = ${threadId} RETURNING *`;
    yield* sql`DELETE FROM thread_follow_inbox WHERE thread_id = ${threadId}`;
    yield* sql`DELETE FROM thread_follow_limits WHERE thread_id = ${threadId}`;
    yield* sql`DELETE FROM thread_follow_woken WHERE thread_id = ${threadId}`;
    yield* sql`DELETE FROM thread_follow_turns WHERE thread_id = ${threadId}`;
    held.delete(threadId);
    yield* PubSub.publishAll(
      localChanges,
      gone.map((row) => ({ type: "unfollowed" as const, follow: toFollow(row) })),
    );
    for (const row of gone) yield* removed(toFollow(row));
    for (const row of linked) yield* removed(linkedFollowOf(row));
  }, Effect.orDie);

  const afterSequence = yield* eventSink.latestSequence();
  // Deleted while an earlier build ran, which knew nothing of follows.
  const deletedMeanwhile = yield* sql<{ thread_id: string }>`
    SELECT t.thread_id FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NOT NULL AND t.thread_id IN (
      SELECT thread_id FROM thread_follows UNION SELECT source_thread_id FROM thread_follows
      UNION SELECT thread_id FROM thread_follow_links)`;
  yield* Effect.forEach(deletedMeanwhile, (row) => forgetDeleted(ThreadId.make(row.thread_id)), {
    discard: true,
  });
  yield* eventSink.stream({ afterSequence, eventType: "thread.deleted" }).pipe(
    Stream.runForEach(({ event }) => forgetDeleted(event.threadId)),
    Effect.catchCause((cause) =>
      Effect.logWarning("Follows of deleted threads stay until a restart.", { cause }),
    ),
    Effect.forkScoped,
  );

  const assertHere = Effect.fnUntraced(function* (ids: ReadonlyArray<ThreadId>) {
    for (const id of ids) {
      const thread = yield* projections.findThread(id).pipe(Effect.orDie);
      if (thread === null || thread.deletedAt !== null) {
        return yield* new ThreadFollowError({ detail: `Thread ${id} is not in this environment.` });
      }
    }
  });

  /**
   * When the threads that one follows were captains. What a captain writes is not for its user, so
   * `isUpdate` leaves it out and `sentByCaptains` reads what it told them instead.
   */
  const followedCaptainTerms = Effect.fnUntraced(function* (threadId: ThreadId) {
    const sources = yield* sql<{ id: ThreadId }>`
      SELECT source_thread_id AS id FROM thread_follows WHERE thread_id = ${threadId}`;
    const terms = yield* readCaptainTerms(
      sql,
      sources.map(({ id }) => id),
    );
    return [...terms].flatMap(([id, ofThread]) =>
      ofThread.map((term) => ({ ...term, threadId: id })),
    );
  });
  type FollowedTerms = Effect.Success<ReturnType<typeof followedCaptainTerms>>;
  /** A message a follower is told about: a person's, or the last reply of a finished run. */
  const isUpdate = (
    terms: FollowedTerms,
  ) => sql`((m.role = 'user' AND json_extract(m.payload_json, '$.createdBy') = 'user')
    OR (m.role = 'assistant' AND r.status IN ('completed', 'failed', 'interrupted')
      AND NOT ${duringCaptain(sql, terms, sql`m.created_at`, sql`m.thread_id`)}
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_messages later
        WHERE later.run_id = m.run_id AND later.thread_id = m.thread_id AND later.role = 'assistant'
          AND (later.created_at, later.message_id) > (m.created_at, m.message_id))))`;

  /** Spelled as the partial index's predicate, so only items that keep their output are read. */
  const isSent = (item: string) => {
    const column = (name: string) => sql.literal(`${item}.${name}`);
    const toolName = sql`json_extract(${column("payload_json")}, '$.toolName')`;
    return sql`${column("inline_work_output")} >= 0 AND ${column("inline_work_output")} = 1
      AND ${column("type")} = 'dynamic_tool' AND ${column("status")} = 'completed'
      AND (${toolName} LIKE ${`%${MESSAGE_USER_TOOL_NAME}%`} OR ${toolName} = 'execute')
      AND ${column("payload_json")} LIKE '%sentMessage%'`;
  };
  /** The last thing each finished run of a followed captain told its user, and no follower of it heard. */
  const sentByCaptains = (threadId: ThreadId, terms: FollowedTerms) =>
    sql<{
      id: string;
      source: string;
      title: string;
      run_id: string;
      call: string;
      act_since: string | null;
      created_at: string;
      completed_at: string;
    }>`
      SELECT i.turn_item_id AS id, i.thread_id AS source, i.run_id, f.act_since,
        json_extract(t.payload_json, '$.title') AS title,
        json_extract(i.payload_json, '$.toolName', '$.output') AS call,
        i.updated_at AS created_at, r.completed_at
      FROM thread_follows f
      CROSS JOIN orchestration_v2_projection_threads t ON t.thread_id = f.source_thread_id
      CROSS JOIN orchestration_v2_projection_turn_items i ON i.thread_id = t.thread_id
      JOIN orchestration_v2_projection_runs r ON r.run_id = i.run_id
      WHERE f.thread_id = ${threadId}
        AND t.deleted_at IS NULL
        AND ${duringCaptain(sql, terms, sql`i.updated_at`, sql`i.thread_id`)}
        AND r.status IN ('completed', 'failed', 'interrupted')
        AND ${isSent("i")}
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items later
          WHERE later.run_id = i.run_id AND later.thread_id = i.thread_id AND ${isSent("later")}
            AND (later.ordinal, later.turn_item_id) > (i.ordinal, i.turn_item_id))
        AND NOT EXISTS (SELECT 1 FROM thread_follows_delivered d
          WHERE d.thread_id = ${threadId} AND d.message_id = i.turn_item_id)
      ORDER BY i.updated_at, i.turn_item_id`.pipe(
      Effect.map((rows) =>
        rows.flatMap(({ call, ...row }) => {
          const [toolName, output] = decodeCall(call);
          const text = sentMessageFromToolItem({ toolName, output });
          return text === undefined ? [] : [{ ...row, text }];
        }),
      ),
    );

  return ThreadFollows.of({
    all,
    states,
    hasGuestLink: Effect.fn("ThreadFollows.hasGuestLink")(function* (threadId) {
      return yield* hasThreadLink(sql, threadId).pipe(Effect.orDie);
    }),
    forThread: Effect.fn("ThreadFollows.forThread")(function* (id) {
      const local =
        yield* sql<LocalRow>`SELECT thread_id, source_thread_id, act_since FROM thread_follows
        WHERE thread_id = ${id} OR source_thread_id = ${id} ORDER BY rowid`;
      const linked =
        yield* sql<LinkRow>`SELECT * FROM thread_follow_links WHERE thread_id = ${id} ORDER BY rowid`;
      const follows = [...local.map(localState), ...linked.map(linkedState)];
      return {
        follows,
        budget: follows.some((f) => f.threadId === id) ? yield* readBudget(id) : undefined,
      };
    }, Effect.orDie),
    follow: Effect.fn("ThreadFollows.follow")(function* (follow, options) {
      const { threadId, sourceThreadId } = follow;
      if (threadId === sourceThreadId) {
        return yield* new ThreadFollowError({ detail: "A thread cannot follow itself." });
      }
      yield* assertHere([threadId, sourceThreadId]);
      const now = yield* nowIso;
      const since = options?.act === true ? now : null;
      const added = yield* sql<LocalRow>`
        INSERT INTO thread_follows (thread_id, source_thread_id, act_since)
        VALUES (${threadId}, ${sourceThreadId}, ${since}) ON CONFLICT DO NOTHING RETURNING *`.pipe(
        Effect.orDie,
      );
      if (added[0]) {
        yield* updated(localState(added[0]));
        yield* PubSub.publish(localChanges, {
          type: "followed",
          follow: { threadId, sourceThreadId },
        });
      } else if (options?.act !== undefined) {
        const [row] =
          yield* sql<LocalRow>`UPDATE thread_follows SET act_since = ${options.act ? sql`COALESCE(act_since, ${now})` : null}
          WHERE thread_id = ${threadId} AND source_thread_id = ${sourceThreadId} RETURNING *`.pipe(
            Effect.orDie,
          );
        if (row) yield* updated(localState(row));
      }
    }),
    updateLinked: Effect.fn("ThreadFollows.updateLinked")(function* (follow, { act, accepted }) {
      const now = yield* nowIso;
      const acts = accepted ? act === true : act;
      const isCovered =
        acts === true && !accepted
          ? sql`(others_write = 0 OR accepted_at IS NULL OR act_since IS NOT NULL)`
          : sql`TRUE`;
      const changed = yield* sql<LinkRow>`UPDATE thread_follow_links SET
          act_since = ${
            acts === undefined ? sql`act_since` : acts ? sql`COALESCE(act_since, ${now})` : null
          },
          accepted_at = COALESCE(accepted_at, ${accepted ? now : null})
        WHERE ${isLink(follow)} AND ${isCovered} RETURNING *`.pipe(Effect.orDie);
      if (changed[0]) {
        yield* updated(linkedState(changed[0]));
        return true;
      }
      const known = yield* sql`SELECT 1 FROM thread_follow_links WHERE ${isLink(follow)}`.pipe(
        Effect.orDie,
      );
      if (known.length > 0) return yield* new ThreadFollowError({ detail: ACCEPTED_TO_TELL });
      return false;
    }),
    followLinked: Effect.fn("ThreadFollows.followLinked")(function* (follow, options) {
      yield* assertHere([follow.threadId]);
      const now = yield* nowIso;
      const added = yield* sql<LinkRow>`INSERT INTO thread_follow_links (thread_id, environment_id,
          source_thread_id, act_since, others_write, accepted_at, title, environment)
        SELECT ${follow.threadId}, ${follow.sourceEnvironmentId}, ${follow.sourceThreadId},
          ${options.act === true ? now : null}, ${options.othersWrite ? 1 : 0},
          ${options.accepted ? now : null}, ${options.title}, ${options.environment}
        WHERE (SELECT count(*) FROM thread_follow_links) < ${LINKED_LIMIT}
        ON CONFLICT DO NOTHING RETURNING *`.pipe(Effect.orDie);
      if (!added[0]) {
        return yield* new ThreadFollowError({
          detail: `Threads here already follow ${LINKED_LIMIT} threads in other environments. Unfollow one first.`,
        });
      }
      yield* updated(linkedState(added[0]));
    }),
    unfollow: Effect.fn("ThreadFollows.unfollow")(function* (follow) {
      const { threadId, sourceThreadId, sourceEnvironmentId } = follow;
      if (sourceEnvironmentId === undefined) {
        yield* sql`DELETE FROM thread_follows
          WHERE thread_id = ${threadId} AND source_thread_id = ${sourceThreadId}`;
        yield* PubSub.publish(localChanges, {
          type: "unfollowed",
          follow: { threadId, sourceThreadId },
        });
      } else {
        const linked = { threadId, sourceThreadId, sourceEnvironmentId };
        yield* sql`DELETE FROM thread_follow_links WHERE ${isLink(linked)}`;
        yield* sql`DELETE FROM thread_follow_inbox WHERE ${isLink(linked)}`;
      }
      yield* removed(follow);
    }, Effect.orDie),
    limits,
    setLimits: Effect.fn("ThreadFollows.setLimits")(function* (threadId, next) {
      yield* sql`INSERT INTO thread_follow_limits (thread_id, tokens, turns, quiet_seconds)
        VALUES (${threadId}, ${next.tokens}, ${next.turns}, ${next.quietSeconds})
        ON CONFLICT DO UPDATE SET tokens = excluded.tokens, turns = excluded.turns,
          quiet_seconds = excluded.quiet_seconds`;
      held.delete(threadId);
      yield* budgetChanged(threadId);
    }, Effect.orDie),
    events: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          if (input.budget) return budgetEvents(input.budget.threadId, input.budget.pauseOnly);
          if (input.changes) {
            const live = yield* PubSub.subscribe(edges);
            return Stream.concat(
              Stream.fromEffect(
                Effect.map(graph, (follows): ThreadFollowsEvent => ({ type: "graph", follows })),
              ),
              Stream.fromSubscription(live),
            );
          }
          if (input.states) {
            const live = yield* PubSub.subscribe(touched);
            return Stream.concat(
              Stream.fromEffect(states),
              Stream.fromSubscription(live).pipe(Stream.mapEffect(() => states)),
            ).pipe(
              Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
            );
          }
          const live = yield* PubSub.subscribe(localChanges);
          return Stream.concat(
            Stream.fromEffect(
              Effect.map(all, (follows): ThreadFollowsEvent => ({ type: "snapshot", follows })),
            ),
            Stream.fromSubscription(live),
          );
        }),
      ),
    pendingUpdates: Effect.fn("ThreadFollows.pendingUpdates")(function* (threadId) {
      const terms = yield* followedCaptainTerms(threadId);
      // Only the newest texts can fit a delivery; older rows are read to be counted and marked.
      const here = yield* sql<{
        message_id: string;
        thread_id: string;
        title: string;
        role: string;
        text: string;
        created_at: string;
      }>`
        SELECT m.message_id, m.thread_id, m.role, m.created_at,
          CASE WHEN ROW_NUMBER() OVER (ORDER BY m.created_at DESC, m.message_id DESC) <= 400
            THEN substr(json_extract(m.payload_json, '$.text'), 1, 6001) ELSE '' END AS text,
          json_extract(t.payload_json, '$.title') AS title
        FROM thread_follows f
        JOIN orchestration_v2_projection_threads t ON t.thread_id = f.source_thread_id
        JOIN orchestration_v2_projection_messages m ON m.thread_id = f.source_thread_id
        LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
        WHERE f.thread_id = ${threadId}
          AND t.deleted_at IS NULL
          AND m.streaming = 0
          AND trim(json_extract(m.payload_json, '$.text'), char(9, 10, 13, 32)) <> ''
          AND NOT EXISTS (SELECT 1 FROM thread_follows_delivered d
            WHERE d.thread_id = ${threadId} AND d.message_id = m.message_id)
          AND ${isUpdate(terms)}
        ORDER BY m.created_at, m.message_id`;
      const sent = yield* sentByCaptains(threadId, terms);
      const people = new Map<string, string | null>();
      for (const thread_id of [...here.map((row) => row.thread_id), ...sent.map((s) => s.source)]) {
        if (!people.has(thread_id)) {
          people.set(thread_id, yield* personOfThread(ThreadId.make(thread_id)));
        }
      }
      const elsewhere = yield* sql<{
        id: number;
        source_thread_id: string;
        environment_id: string;
        environment: string;
        title: string;
        role: string;
        person: string | null;
        text: string;
        clipped: number;
        created_at: string;
      }>`
        SELECT i.id, i.source_thread_id, i.environment_id, l.environment, l.title,
          i.role, i.person, i.text, i.clipped, i.created_at
        FROM thread_follow_inbox i JOIN thread_follow_links l USING (thread_id, environment_id, source_thread_id)
        WHERE i.thread_id = ${threadId} AND i.received_at IS NOT NULL AND ${delivers(sql)}
        ORDER BY i.id`;
      const updates: FollowedUpdate[] = here.map((row) => ({
        id: row.message_id,
        threadId: ThreadId.make(row.thread_id),
        title: row.title,
        role: row.role === "user" ? "user" : "assistant",
        person: people.get(row.thread_id) ?? null,
        text: row.text,
        createdAt: row.created_at,
      }));
      for (const row of sent) {
        updates.push({
          id: row.id,
          threadId: ThreadId.make(row.source),
          title: row.title,
          role: "assistant",
          person: people.get(row.source) ?? null,
          text: row.text,
          createdAt: row.created_at,
        });
      }
      for (const row of elsewhere) {
        updates.push({
          id: String(row.id),
          threadId: ThreadId.make(row.source_thread_id),
          title: row.title,
          environment: { id: EnvironmentId.make(row.environment_id), label: row.environment },
          role: row.role === "user" ? "user" : "assistant",
          person: row.person,
          text: row.text,
          clipped: row.clipped === 1,
          createdAt: row.created_at,
        });
      }
      return [here, sent, elsewhere].filter(({ length }) => length > 0).length < 2
        ? updates
        : updates.sort((left, right) =>
            left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
          );
    }, Effect.orDie),
    markDelivered: Effect.fn("ThreadFollows.markDelivered")(function* (threadId, updates) {
      yield* Effect.forEach(
        updates,
        ({ id, environment }) =>
          environment === undefined
            ? sql`INSERT INTO thread_follows_delivered (thread_id, message_id)
                VALUES (${threadId}, ${id}) ON CONFLICT DO NOTHING`
            : sql`DELETE FROM thread_follow_inbox WHERE id = ${Number(id)}`,
        { discard: true },
      ).pipe(sql.withTransaction);
      if (held.delete(threadId)) yield* budgetChanged(threadId);
    }, Effect.orDie),

    linked: Effect.map(linkRows, (links) =>
      links.flatMap((row): LinkedFollow[] =>
        isWaiting(row)
          ? []
          : [
              {
                follow: linkedFollowOf(row),
                started: row.started === 1,
                cursor: row.cursor,
                cursorItem: row.cursor_item,
                seenAt: row.seen_at,
                othersWrite: row.others_write === 1,
              },
            ],
      ),
    ).pipe(Effect.orDie),
    recordRead: Effect.fn("ThreadFollows.recordRead")(function* (follow, read) {
      const now = yield* nowIso;
      const link = isLink(follow);
      const changed = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [before] = yield* sql<LinkRow>`SELECT * FROM thread_follow_links WHERE ${link}`;
          // Unfollowed while it was read.
          if (before === undefined) return;
          for (const message of read.messages) {
            // Only the last thing a run says is told, so each reply takes the place of the one before.
            if (message.role === "assistant") {
              yield* sql`DELETE FROM thread_follow_inbox
                WHERE ${link} AND run_id = ${message.runId} AND received_at IS NULL`;
            }
            yield* sql`INSERT INTO thread_follow_inbox ${sql.insert({
              thread_id: follow.threadId,
              environment_id: follow.sourceEnvironmentId,
              source_thread_id: follow.sourceThreadId,
              run_id: message.role === "assistant" ? message.runId : null,
              role: message.role,
              person: message.person,
              text: message.text,
              clipped: message.clipped ? 1 : 0,
              created_at: message.createdAt,
              received_at: message.role === "user" ? now : null,
              wakes: message.wakes ? 1 : 0,
            })}`;
          }
          const waiting = yield* sql<{ id: number; run_id: string }>`
            SELECT id, run_id FROM thread_follow_inbox WHERE ${link} AND received_at IS NULL`;
          for (const { id, run_id } of waiting) {
            const end = read.ended(run_id as RunId);
            if (end === "replied") {
              yield* sql`UPDATE thread_follow_inbox SET received_at = ${now} WHERE id = ${id}`;
            } else if (end === "dropped") {
              yield* sql`DELETE FROM thread_follow_inbox WHERE id = ${id}`;
            }
          }
          if (read.messages.length > 0) {
            yield* sql`UPDATE thread_follow_inbox SET text = '' WHERE ${link} AND text <> ''
              AND id <= (SELECT id FROM thread_follow_inbox WHERE ${link}
                ORDER BY id DESC LIMIT 1 OFFSET ${KEPT_TEXTS})`;
          }
          yield* sql`UPDATE thread_follow_links SET title = ${read.title},
            environment = ${read.environment}, problem = NULL, busy = ${read.busy ? 1 : 0},
            started = ${read.started ? 1 : 0}, cursor = ${read.cursor},
            cursor_item = ${read.cursorItem}, seen_at = ${read.seenAt} WHERE ${link}`;
          if (
            before.problem !== null ||
            before.title !== read.title ||
            before.environment !== read.environment
          ) {
            return linkedState({
              ...before,
              title: read.title,
              environment: read.environment,
              problem: null,
            });
          }
        }),
      );
      if (changed) yield* updated(changed);
    }, Effect.orDie),
    recordProblem: Effect.fn("ThreadFollows.recordProblem")(function* (follow, problem) {
      const changed =
        yield* sql<LinkRow>`UPDATE thread_follow_links SET problem = ${problem}, busy = 0
        WHERE ${isLink(follow)} AND problem IS NOT ${problem} RETURNING *`;
      for (const row of changed) yield* updated(linkedState(row));
    }, Effect.orDie),

    recordShared: Effect.fn("ThreadFollows.recordShared")(function* (environmentId) {
      const changed = yield* sql<LinkRow>`UPDATE thread_follow_links SET others_write = 1
        WHERE environment_id = ${environmentId} AND others_write = 0 RETURNING *`;
      for (const row of changed) yield* updated(linkedState(row));
    }, Effect.orDie),

    acting: sql<{ thread_id: string; stamp: string }>`
      SELECT thread_id, group_concat(stamp) AS stamp FROM (
        SELECT f.thread_id, f.act_since || t.updated_at AS stamp FROM thread_follows f
        JOIN orchestration_v2_projection_threads t ON t.thread_id = f.source_thread_id
        WHERE f.act_since IS NOT NULL
        UNION ALL SELECT l.thread_id, l.act_since || l.busy || COALESCE(MAX(i.id), '')
          || COALESCE(MAX(i.received_at), '') FROM thread_follow_links l
        LEFT JOIN thread_follow_inbox i USING (thread_id, environment_id, source_thread_id)
        WHERE l.act_since IS NOT NULL AND ${delivers(sql)}
        GROUP BY l.thread_id, l.environment_id, l.source_thread_id)
      GROUP BY thread_id`.pipe(
      Effect.map((threads) =>
        threads.map(({ thread_id, stamp }) => ({ threadId: ThreadId.make(thread_id), stamp })),
      ),
      Effect.tap(
        Effect.fnUntraced(function* (threads) {
          // The budget holds nothing back where no follow acts any more.
          const idle = [...held.keys()].filter((id) => !threads.some((t) => t.threadId === id));
          if (idle.length === 0) return;
          for (const threadId of idle) {
            held.delete(threadId);
            yield* budgetChanged(threadId);
          }
        }),
      ),
      Effect.orDie,
    ),
    news: Effect.fn("ThreadFollows.news")(function* (threadId) {
      const [woken] = yield* sql<{ through: string }>`
        SELECT through FROM thread_follow_woken WHERE thread_id = ${threadId}`;
      const through = woken?.through ?? "";
      const terms = yield* followedCaptainTerms(threadId);
      const messages = yield* sql<{
        source: string;
        at: string;
        run_id: string | null;
        role: string;
      }>`
        SELECT f.source_thread_id AS source, m.role, m.run_id,
          CASE m.role WHEN 'user' THEN m.created_at ELSE r.completed_at END AS at
        FROM thread_follows f
        JOIN orchestration_v2_projection_messages m ON m.thread_id = f.source_thread_id
        LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
        WHERE f.thread_id = ${threadId} AND f.act_since IS NOT NULL
          AND CASE m.role WHEN 'user' THEN m.created_at ELSE r.completed_at END
            > MAX(f.act_since, ${through})
          AND m.streaming = 0
          AND trim(json_extract(m.payload_json, '$.text'), char(9, 10, 13, 32)) <> ''
          AND NOT EXISTS (SELECT 1 FROM thread_follows_delivered d
            WHERE d.thread_id = ${threadId} AND d.message_id = m.message_id)
          AND ${isUpdate(terms)}
        ORDER BY at DESC`;
      const here = [...messages];
      for (const { source, run_id, act_since, completed_at } of yield* sentByCaptains(
        threadId,
        terms,
      )) {
        if (act_since === null || completed_at <= act_since || completed_at <= through) continue;
        here.push({ source, at: completed_at, run_id, role: "assistant" });
      }
      here.sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0));
      const quiet = yield* followStartedRuns(
        sql,
        here.flatMap(({ role, run_id }) =>
          role === "assistant" && run_id !== null ? [run_id as RunId] : [],
        ),
      );
      const elsewhere = yield* sql<{ source: string; at: string; busy: number }>`
        SELECT i.source_thread_id AS source, MAX(i.received_at) AS at, l.busy
        FROM thread_follow_inbox i JOIN thread_follow_links l USING (thread_id, environment_id, source_thread_id)
        WHERE i.thread_id = ${threadId} AND i.wakes = 1 AND l.act_since IS NOT NULL
          AND i.received_at > MAX(l.act_since, ${through}) AND ${delivers(sql)}
        GROUP BY i.environment_id, i.source_thread_id`;
      const newest = new Map<string, FollowNews>();
      for (const { source, at, role, run_id } of here) {
        if (role === "assistant" && quiet.has(run_id as RunId)) continue;
        if (!newest.has(source)) {
          newest.set(source, { at, sourceThreadId: ThreadId.make(source), busy: null });
        }
      }
      if (newest.size === 0 && elsewhere.length === 0 && held.delete(threadId))
        yield* budgetChanged(threadId);
      return [
        ...newest.values(),
        ...elsewhere.map(({ source, at, busy }) => ({
          at,
          sourceThreadId: ThreadId.make(source),
          busy: busy === 1,
        })),
      ];
    }, Effect.orDie),
    affords: Effect.fn("ThreadFollows.affords")(function* (threadId, tokens) {
      const {
        budget: { paused },
      } = yield* budgetOf(threadId, tokens);
      if (paused === undefined) {
        if (held.delete(threadId)) yield* budgetChanged(threadId);
        return true;
      }
      if (held.get(threadId) !== tokens) {
        held.set(threadId, tokens);
        yield* budgetChanged(threadId);
      }
      return false;
    }),
    recordTurn: Effect.fn("ThreadFollows.recordTurn")(function* (threadId, { through, tokens }) {
      const now = yield* Clock.currentTimeMillis;
      yield* sql`INSERT INTO thread_follow_woken (thread_id, through) VALUES (${threadId}, ${through})
        ON CONFLICT DO UPDATE SET through = excluded.through`;
      if (tokens === null) return;
      yield* sql`DELETE FROM thread_follow_turns WHERE at <= ${now - DAY_MS}`;
      yield* sql`INSERT INTO thread_follow_turns (thread_id, at, tokens)
        VALUES (${threadId}, ${now}, ${tokens})`;
      yield* budgetChanged(threadId);
    }, Effect.orDie),
  });
});

export const layer = Layer.effect(ThreadFollows, make.pipe(Effect.orDie));
