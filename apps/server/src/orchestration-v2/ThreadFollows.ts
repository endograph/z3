import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ThreadFollow,
  ThreadFollowError,
  type ThreadFollowsEvent,
} from "@t3tools/contracts/threadFollows";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export interface FollowedUpdate {
  readonly messageId: string;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

/** Own tables, outside the numbered migrations, so a stock server still opens the database. */
export const createTables = Effect.fn("ThreadFollows.createTables")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follows (
    thread_id TEXT NOT NULL, source_thread_id TEXT NOT NULL, PRIMARY KEY (thread_id, source_thread_id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS thread_follows_delivered (
    thread_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY (thread_id, message_id))`;
});

/**
 * Which threads follow which. It starts nothing: a follower hears what is new when its own next
 * turn starts, so two threads that follow each other cannot loop. Callers check whose threads
 * they are.
 */
export class ThreadFollows extends Context.Service<
  ThreadFollows,
  {
    readonly all: Effect.Effect<ReadonlyArray<ThreadFollow>>;
    readonly follow: (follow: ThreadFollow) => Effect.Effect<void, ThreadFollowError>;
    readonly unfollow: (follow: ThreadFollow) => Effect.Effect<void>;
    readonly events: Stream.Stream<ThreadFollowsEvent>;
    /** What people asked in the threads this one follows, and how each finished run ended, oldest first. */
    readonly pendingUpdates: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<FollowedUpdate>>;
    readonly markDelivered: (
      threadId: ThreadId,
      messageIds: ReadonlyArray<string>,
    ) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadFollows") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const changes = yield* PubSub.unbounded<ThreadFollowsEvent>();

  yield* createTables(sql);

  const toFollow = (row: { readonly thread_id: string; readonly source_thread_id: string }) => ({
    threadId: ThreadId.make(row.thread_id),
    sourceThreadId: ThreadId.make(row.source_thread_id),
  });
  const all = sql<{ thread_id: string; source_thread_id: string }>`
    SELECT thread_id, source_thread_id FROM thread_follows ORDER BY rowid`.pipe(
    Effect.map((rows) => rows.map(toFollow)),
    Effect.orDie,
  );

  const forgetDeleted = Effect.fn("ThreadFollows.forgetDeleted")(function* (threadId: ThreadId) {
    const gone = yield* sql<{ thread_id: string; source_thread_id: string }>`
      DELETE FROM thread_follows WHERE thread_id = ${threadId} OR source_thread_id = ${threadId}
      RETURNING thread_id, source_thread_id`;
    yield* sql`DELETE FROM thread_follows_delivered WHERE thread_id = ${threadId}`;
    yield* PubSub.publishAll(
      changes,
      gone.map((row) => ({ type: "unfollowed" as const, follow: toFollow(row) })),
    );
  }, Effect.orDie);

  const afterSequence = yield* eventSink.latestSequence();
  // Deleted while an earlier build ran, which knew nothing of follows.
  yield* sql`
    DELETE FROM thread_follows WHERE EXISTS (
      SELECT 1 FROM orchestration_v2_projection_threads t
      WHERE t.thread_id IN (thread_follows.thread_id, thread_follows.source_thread_id)
        AND t.deleted_at IS NOT NULL)`;
  yield* eventSink.stream({ afterSequence, eventType: "thread.deleted" }).pipe(
    Stream.runForEach(({ event }) => forgetDeleted(event.threadId)),
    Effect.catchCause((cause) =>
      Effect.logWarning("Follows of deleted threads stay until a restart.", { cause }),
    ),
    Effect.forkScoped,
  );

  return ThreadFollows.of({
    all,
    follow: Effect.fn("ThreadFollows.follow")(function* (follow) {
      const { threadId, sourceThreadId } = follow;
      if (threadId === sourceThreadId) {
        return yield* new ThreadFollowError({ detail: "A thread cannot follow itself." });
      }
      for (const id of [threadId, sourceThreadId]) {
        const thread = yield* projections.findThread(id).pipe(Effect.orDie);
        if (thread === null || thread.deletedAt !== null) {
          return yield* new ThreadFollowError({
            detail: `Thread ${id} is not in this environment. A thread can only follow another one in its own environment.`,
          });
        }
      }
      const added = yield* sql`
        INSERT INTO thread_follows (thread_id, source_thread_id)
        VALUES (${threadId}, ${sourceThreadId}) ON CONFLICT DO NOTHING RETURNING thread_id`.pipe(
        Effect.orDie,
      );
      if (added.length > 0) yield* PubSub.publish(changes, { type: "followed", follow });
    }),
    unfollow: Effect.fn("ThreadFollows.unfollow")(function* (follow) {
      yield* sql`DELETE FROM thread_follows
        WHERE thread_id = ${follow.threadId} AND source_thread_id = ${follow.sourceThreadId}`;
      yield* PubSub.publish(changes, { type: "unfollowed", follow });
    }, Effect.orDie),
    events: Stream.unwrap(
      Effect.gen(function* () {
        const live = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(
            Effect.map(all, (follows): ThreadFollowsEvent => ({ type: "snapshot", follows })),
          ),
          Stream.fromSubscription(live),
        );
      }),
    ),
    pendingUpdates: Effect.fn("ThreadFollows.pendingUpdates")(function* (threadId) {
      const rows = yield* sql<{
        message_id: string;
        thread_id: string;
        title: string;
        role: string;
        text: string | null;
        created_at: string;
      }>`
        SELECT m.message_id, m.thread_id, m.role, m.created_at,
          json_extract(m.payload_json, '$.text') AS text,
          json_extract(t.payload_json, '$.title') AS title
        FROM thread_follows f
        JOIN orchestration_v2_projection_threads t ON t.thread_id = f.source_thread_id
        JOIN orchestration_v2_projection_messages m ON m.thread_id = f.source_thread_id
        LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
        WHERE f.thread_id = ${threadId}
          AND t.deleted_at IS NULL
          AND m.streaming = 0
          AND NOT EXISTS (SELECT 1 FROM thread_follows_delivered d
            WHERE d.thread_id = ${threadId} AND d.message_id = m.message_id)
          AND ((m.role = 'user' AND json_extract(m.payload_json, '$.createdBy') = 'user')
            OR (m.role = 'assistant' AND r.status IN ('completed', 'failed', 'interrupted')
              AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_messages later
                WHERE later.run_id = m.run_id AND later.thread_id = m.thread_id
                  AND later.role = 'assistant'
                  AND (later.created_at, later.message_id) > (m.created_at, m.message_id))))
        ORDER BY m.created_at, m.message_id`;
      return rows.flatMap((row): FollowedUpdate[] =>
        !row.text?.trim()
          ? []
          : [
              {
                messageId: row.message_id,
                threadId: ThreadId.make(row.thread_id),
                title: row.title,
                role: row.role === "user" ? "user" : "assistant",
                text: row.text,
                createdAt: row.created_at,
              },
            ],
      );
    }, Effect.orDie),
    markDelivered: Effect.fn("ThreadFollows.markDelivered")(function* (threadId, messageIds) {
      yield* Effect.forEach(
        messageIds,
        (messageId) => sql`
          INSERT INTO thread_follows_delivered (thread_id, message_id)
          VALUES (${threadId}, ${messageId}) ON CONFLICT DO NOTHING`,
        { discard: true },
      );
    }, Effect.orDie),
  });
});

export const layer = Layer.effect(ThreadFollows, make.pipe(Effect.orDie));
