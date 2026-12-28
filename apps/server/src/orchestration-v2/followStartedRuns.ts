import type { RunId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** Turns T3 opens to go on with earlier ones; their cause is the turn they go on from. */
const CONTINUING_KINDS = new Set([
  "subagent",
  "command",
  "background_command",
  "background_task",
  "delegated_task",
  "system",
]);
const WALK_LIMIT = 50;

/** What says why a run started. */
interface Cause {
  readonly previous: string | null;
  readonly restarted: string | null;
  readonly kind: string | null;
  readonly pull_request: string | null;
  readonly source_run: string | null;
  readonly parent_run: string | null;
  readonly sender_run: string | null;
}

/**
 * Which of these runs a follow started, directly or through work or a message of one it started.
 * Their replies start no turn in a thread that follows them, or two that follow each other would
 * work forever. A cause too far back counts as one: a missed wake is only late, a loop is not.
 */
export const followStartedRuns = Effect.fn("ThreadFollows.followStartedRuns")(function* (
  sql: SqlClient.SqlClient,
  runIds: ReadonlyArray<RunId>,
) {
  const started = new Set<RunId>();
  for (const runId of new Set(runIds)) {
    let current: string | null = runId;
    let isStarted = true;
    for (let steps = 0; steps < WALK_LIMIT; steps += 1) {
      const [run]: ReadonlyArray<Cause> = yield* sql<Cause>`
        SELECT json_extract(r.payload_json, '$.restartContinuationOfRunId') AS restarted,
          json_extract(m.payload_json, '$.notification.source.kind') AS kind,
          json_type(m.payload_json, '$.notification.source.pullRequest') AS pull_request,
          json_extract(m.payload_json, '$.notification.sourceRunId') AS source_run,
          json_extract(m.payload_json, '$.delegatedCompletion.parentRunId') AS parent_run,
          (SELECT before.run_id FROM orchestration_v2_projection_runs before
            WHERE before.thread_id = r.thread_id AND before.ordinal < r.ordinal
            ORDER BY before.ordinal DESC LIMIT 1) AS previous,
          (SELECT sending.run_id FROM orchestration_v2_projection_runs sending
            WHERE sending.thread_id = json_extract(m.payload_json, '$.senderThreadId')
              AND sending.requested_at <= m.created_at
            ORDER BY sending.ordinal DESC LIMIT 1) AS sender_run
        FROM orchestration_v2_projection_runs r
        LEFT JOIN orchestration_v2_projection_messages m
          ON m.message_id = json_extract(r.payload_json, '$.userMessageId')
        WHERE r.run_id = ${current}`;
      if (run === undefined) break;
      if (run.kind === "followed_threads") break;
      const continues: boolean =
        run.restarted !== null ||
        run.parent_run !== null ||
        run.sender_run !== null ||
        (run.kind !== null &&
          (CONTINUING_KINDS.has(run.kind) ||
            (run.kind === "monitor" && run.pull_request === null)));
      const next: string | null = continues
        ? (run.restarted ?? run.parent_run ?? run.sender_run ?? run.source_run ?? run.previous)
        : null;
      if (next === null) {
        isStarted = false;
        break;
      }
      current = next;
    }
    if (isStarted) started.add(runId);
  }
  return started;
});
