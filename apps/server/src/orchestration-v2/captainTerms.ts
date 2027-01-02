import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CaptainTerm } from "@t3tools/shared/captain";
import { CAPTAIN_ROLE_ITEM_PREFIX } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

/** What the timeline's markers of a role change say. Old threads have these texts stored, so keep them. */
export const BECAME_CAPTAIN = "Became a captain";
export const STOPPED_BEING_CAPTAIN = "Stopped being a captain";

/**
 * When each of these threads was a captain, from the markers its role changes left. Text stays
 * hidden by when it was written, so others read a thread through this and not through its current
 * role. A fork shows what its source said until then, and hides what its source hid.
 */
export const readCaptainTerms = Effect.fn("readCaptainTerms")(function* (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ThreadId>,
) {
  const terms = new Map<ThreadId, ReadonlyArray<CaptainTerm>>();
  if (threadIds.length === 0) return terms;
  const rows = yield* sql<{
    readonly id: ThreadId;
    readonly source: string;
    readonly forked_at: string | null;
    readonly created_at: string;
    readonly promoted_at: string | null;
    readonly changed_at: string | null;
    readonly message: string | null;
  }>`
    WITH RECURSIVE source(id, thread_id, payload_json, forked_at) AS (
      SELECT thread_id, thread_id, payload_json, NULL
      FROM orchestration_v2_projection_threads WHERE thread_id IN ${sql.in([...new Set(threadIds)])}
      UNION
      SELECT source.id, parent.thread_id, parent.payload_json,
        json_extract(source.payload_json, '$.createdAt')
      FROM source
      JOIN orchestration_v2_projection_threads parent
        ON parent.thread_id = json_extract(source.payload_json, '$.forkedFrom.threadId')
      WHERE json_extract(source.payload_json, '$.forkedFrom.type') = 'run'
    )
    SELECT source.id, source.thread_id AS source, source.forked_at,
      json_extract(source.payload_json, '$.createdAt') AS created_at,
      json_extract(source.payload_json, '$.captain.promotedAt') AS promoted_at,
      json_extract(mark.payload_json, '$.startedAt') AS changed_at,
      json_extract(mark.payload_json, '$.message') AS message
    FROM source
    LEFT JOIN orchestration_v2_projection_turn_items mark
      ON mark.thread_id = source.thread_id AND mark.type = 'system_notice'
        AND mark.turn_item_id LIKE ${`${CAPTAIN_ROLE_ITEM_PREFIX}%`}
        AND json_extract(mark.payload_json, '$.message')
          IN (${BECAME_CAPTAIN}, ${STOPPED_BEING_CAPTAIN})
        AND json_type(mark.payload_json, '$.captainThread') IS NULL
    ORDER BY source.id, source.thread_id, changed_at`;
  for (const [index, row] of rows.entries()) {
    const add = (from: string, until: string | null) => {
      const end = until === null || (row.forked_at ?? until) < until ? row.forked_at : until;
      if (end !== null && end < from) return;
      terms.set(row.id, [...(terms.get(row.id) ?? []), { from, until: end }]);
    };
    const isSame = (other: (typeof rows)[number] | undefined) =>
      other?.id === row.id && other.source === row.source;
    if (row.message === STOPPED_BEING_CAPTAIN && row.changed_at !== null) {
      const previous = rows[index - 1];
      // No marker before it: the thread was created as a captain.
      add((isSame(previous) ? previous?.changed_at : null) ?? row.created_at, row.changed_at);
    }
    if (row.promoted_at !== null && !isSame(rows[index + 1])) add(row.promoted_at, null);
  }
  return terms;
});

export const readThreadCaptainTerms = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  Effect.map(readCaptainTerms(sql, [threadId]), (terms) => terms.get(threadId) ?? []);

/** `isDuringCaptain` for a query: whether a row of a thread was written while it was a captain. */
export const duringCaptain = (
  sql: SqlClient.SqlClient,
  terms: ReadonlyArray<CaptainTerm & { readonly threadId?: ThreadId }>,
  at: Statement.Fragment,
  threadId?: Statement.Fragment,
) => sql`EXISTS (
  SELECT 1 FROM json_each(${JSON.stringify(terms)}) AS term
  WHERE ${at} >= json_extract(term.value, '$.from')
    AND ${at} <= COALESCE(json_extract(term.value, '$.until'), ${at})
    ${threadId === undefined ? sql`` : sql`AND ${threadId} = json_extract(term.value, '$.threadId')`})`;
