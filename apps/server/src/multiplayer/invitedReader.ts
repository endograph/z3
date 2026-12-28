import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentAuthenticatedPrincipal } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { invitedHistoryPage } from "./invitedView.ts";
import { invitedThreads, isInvitedSession } from "./threadInvites.ts";

/** Older turns of a thread are only served over HTTP, so this one route takes someone invited. */
export const invitedReader = Effect.map(EnvironmentAuthenticatedPrincipal, (principal) =>
  isInvitedSession({ subject: principal.subject, scopes: [...principal.scopes] })
    ? {
        canRead: (sql: SqlClient.SqlClient, threadId: ThreadId) =>
          invitedThreads(sql, principal.subject).pipe(
            Effect.map((threadIds) => threadIds.includes(threadId)),
            Effect.orDie,
          ),
        reduce: invitedHistoryPage,
      }
    : undefined,
);
