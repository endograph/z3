import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { MemberId } from "@t3tools/contracts/multiplayer";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { memberOfSession } from "./subjects.ts";
import { invitedId } from "./threadInvites.ts";

/**
 * Ends the ways in, so that none works again after a change back either. Revoked and not deleted, as
 * whose a thread is can depend on the link it came by. Outside apps stay: only the owner lets one in.
 */
export const endAccess = Effect.fn("endAccess")(function* (
  sql: SqlClient.SqlClient,
  now: string,
  isEnded: (session: { readonly owner: MemberId; readonly isLink: boolean }) => boolean,
) {
  const links = { linksKept: 0, linksEnded: 0 };
  for (const row of yield* sql<{
    session_id: AuthSessionId;
    subject: string;
    expires_at: string;
    member_id: MemberId | null;
    person_id: string | null;
  }>`SELECT s.session_id, s.subject, s.expires_at, l.member_id, f.person_id FROM auth_sessions s
    LEFT JOIN shared_link_sessions l ON l.session_id = s.session_id
    LEFT JOIN shared_thread_follow_sessions f ON f.session_id = s.session_id
    WHERE s.revoked_at IS NULL AND s.session_id NOT IN (SELECT session_id FROM shared_app_sessions)`) {
    const isLink = row.member_id !== null;
    const owner =
      row.member_id ?? (row.person_id === null ? memberOfSession(row) : invitedId(row.person_id));
    const ends = isEnded({ owner, isLink });
    if (isLink && row.expires_at > now) links[ends ? "linksEnded" : "linksKept"] += 1;
    if (ends) {
      yield* sql`UPDATE auth_sessions SET revoked_at = ${now} WHERE session_id = ${row.session_id}`;
    }
  }
  for (const row of yield* sql<{ id: string; subject: string }>`
    SELECT id, subject FROM auth_pairing_links WHERE revoked_at IS NULL AND consumed_at IS NULL`) {
    if (isEnded({ owner: memberOfSession(row), isLink: false })) {
      yield* sql`UPDATE auth_pairing_links SET revoked_at = ${now} WHERE id = ${row.id}`;
    }
  }
  return links;
});
