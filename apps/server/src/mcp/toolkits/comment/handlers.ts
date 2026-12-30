import { CommandId, type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { waitingComments } from "../../../multiplayer/appComments.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CommentToolkit } from "./tools.ts";

/** Together with a comment's length, what one message of the person can bring along. */
const WAITING_LIMIT = 5;
const HOURLY_LIMIT = 60;

const refuse = (
  code: "invalid_request" | "thread_not_found" | "thread_not_sendable",
  message: string,
) => new OrchestratorMcpFailure({ code, message });

export const makePostComment = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const random = yield* SecureRandom.SecureRandom;
  // One at a time, or comments sent together would each pass the limits.
  const posting = yield* Semaphore.make(1);

  return Effect.fn("appComments.post")(
    function* (
      { threadId, text }: { readonly threadId: ThreadId; readonly text: string },
      app: { readonly sessionId: string; readonly name: string },
    ) {
      const thread = yield* projections.findThread(threadId);
      if (thread === null || thread.deletedAt !== null) {
        return yield* refuse("thread_not_found", "There is no such thread.");
      }
      if (thread.archivedAt !== null) {
        return yield* refuse("thread_not_sendable", "This thread is archived.");
      }
      if (thread.lineage.relationshipToParent === "subagent") {
        return yield* refuse(
          "thread_not_sendable",
          `Nobody writes to this agent but the agent that started it. Comment in ${thread.lineage.parentThreadId} instead.`,
        );
      }
      const waiting = yield* waitingComments(sql, threadId);
      // A client that lost the answer asks again.
      if (waiting.some((one) => one.session_id === app.sessionId && one.text === text)) {
        return { threadId };
      }
      if (waiting.length >= WAITING_LIMIT) {
        return yield* refuse(
          "invalid_request",
          `${WAITING_LIMIT} comments already wait here for the thread's person to write. Tell the people in Slack instead.`,
        );
      }
      const now = yield* Clock.currentTimeMillis;
      const hourAgo = now - Duration.toMillis("1 hour");
      // A post cut short left its row without an item. It counts for nothing.
      yield* sql`DELETE FROM shared_comments WHERE created_at < ${hourAgo} AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items i WHERE i.turn_item_id = item_id)`;
      const [recent] = yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM shared_comments c
        JOIN orchestration_v2_projection_turn_items i ON i.turn_item_id = c.item_id
        WHERE c.session_id = ${app.sessionId} AND c.created_at > ${hourAgo}`;
      if ((recent?.count ?? 0) >= HOURLY_LIMIT) {
        return yield* refuse("invalid_request", "Too many comments in the last hour. Try later.");
      }
      const id = yield* random.uuidV4();
      const itemId = TurnItemId.make(`turn-item:comment:${id}`);
      const threads = yield* ThreadManagement.ThreadManagementService;
      // Counts as waiting only once the item stands in the thread, so a post cut short leaves nothing.
      yield* sql`INSERT INTO shared_comments (item_id, thread_id, session_id, author, text, created_at)
        VALUES (${itemId}, ${threadId}, ${app.sessionId}, ${app.name}, ${text}, ${now})`;
      yield* threads.dispatch({
        type: "thread.comment.post",
        commandId: CommandId.make(`comment:${id}`),
        threadId,
        itemId,
        author: app.name,
        text,
      });
      return { threadId };
    },
    posting.withPermits(1),
    Effect.mapError((error) =>
      error._tag === "OrchestratorMcpFailure"
        ? error
        : new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not post the comment. Try once more.",
          }),
    ),
  );
});

export const layer = McpToolAccess.toLayer(
  CommentToolkit,
  Effect.map(makePostComment, (post) => ({ t3_thread_comment: McpToolAccess.comments(post) })),
);
