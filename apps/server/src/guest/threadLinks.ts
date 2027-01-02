import { type GuestShareId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGuestShare } from "@t3tools/contracts/guestShare";
import type { ThreadAccessEntry } from "@t3tools/contracts/multiplayer";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * More guest links per thread than the one `thread.guestShare` holds. That field is upstream's and
 * released clients read it, so these stay out of the thread and in a table of their own.
 */
export const threadLinksTable = `CREATE TABLE IF NOT EXISTS shared_thread_links (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, number INTEGER NOT NULL, host TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, guest_name TEXT, revoked_at TEXT,
  UNIQUE (thread_id, number))`;

interface LinkRow {
  readonly id: GuestShareId;
  readonly thread_id: string;
  readonly number: number;
  readonly host: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly guest_name: string | null;
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/** Numbers are not used again, so `anon2` stays the same link in what people say to each other. */
export const addThreadLink = Effect.fn("ThreadLinks.add")(function* (
  sql: SqlClient.SqlClient,
  link: {
    readonly id: GuestShareId;
    readonly threadId: ThreadId;
    readonly host: string;
    readonly expiresAt: string;
  },
) {
  const added = yield* sql`INSERT INTO shared_thread_links
      (id, thread_id, number, host, created_at, expires_at)
    SELECT ${link.id}, thread_id,
      1 + COALESCE((SELECT MAX(number) FROM shared_thread_links WHERE thread_id = ${link.threadId}), 0),
      ${link.host}, ${yield* nowIso}, ${link.expiresAt}
    FROM orchestration_v2_projection_threads
    WHERE thread_id = ${link.threadId} AND archived_at IS NULL AND deleted_at IS NULL
    RETURNING id`;
  return added.length > 0;
});

/** A link that still works, as the share it stands for. */
export const findThreadLink = Effect.fn("ThreadLinks.find")(function* (
  sql: SqlClient.SqlClient,
  id: string,
) {
  const [row] = yield* sql<LinkRow>`SELECT * FROM shared_thread_links
    WHERE id = ${id} AND revoked_at IS NULL AND expires_at > ${yield* nowIso}`;
  if (row === undefined) return undefined;
  const share: ThreadGuestShare = {
    id: row.id,
    host: row.host,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    guestName: row.guest_name,
    messages: [],
  };
  return { threadId: ThreadId.make(row.thread_id), share };
});

/** Lets in the first browser only. */
export const openThreadLink = Effect.fn("ThreadLinks.open")(function* (
  sql: SqlClient.SqlClient,
  id: string,
  guestName: string,
) {
  const opened = yield* sql`UPDATE shared_thread_links SET guest_name = ${guestName}
    WHERE id = ${id} AND guest_name IS NULL AND revoked_at IS NULL
      AND expires_at > ${yield* nowIso} RETURNING id`;
  return opened.length > 0;
});

export const revokeThreadLink = Effect.fn("ThreadLinks.revoke")(function* (
  sql: SqlClient.SqlClient,
  id: string,
) {
  yield* sql`UPDATE shared_thread_links SET revoked_at = ${yield* nowIso}
    WHERE id = ${id} AND revoked_at IS NULL`;
});

/** Whether a guest may be reading, or may start to, in a thread that shows no `guestShare`. */
export const hasThreadLink = Effect.fn("ThreadLinks.has")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const rows = yield* sql`SELECT 1 FROM shared_thread_links
    WHERE thread_id = ${threadId} AND revoked_at IS NULL AND expires_at > ${yield* nowIso} LIMIT 1`;
  return rows.length > 0;
});

export const threadLinkEntries = Effect.fn("ThreadLinks.entries")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<
    LinkRow & { readonly title: string }
  >`SELECT l.*, t.title FROM shared_thread_links l
    JOIN orchestration_v2_projection_threads t ON t.thread_id = l.thread_id
    WHERE l.revoked_at IS NULL AND l.expires_at > ${yield* nowIso} AND t.deleted_at IS NULL
    ORDER BY l.created_at, l.number`;
  return rows.map((row): ThreadAccessEntry => ({
    id: row.id,
    threadId: ThreadId.make(row.thread_id),
    threadTitle: row.title,
    kind: "link",
    name: `anon${row.number}`,
    ...(row.guest_name === null ? {} : { unverifiedName: row.guest_name }),
    opened: row.guest_name !== null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }));
});
