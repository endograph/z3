import { type MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * What a commons knows about each person's confirmed email. Kept from every email sign-in, also
 * while nobody has to have one, so that turning the rule on troubles fewer people.
 * `shared_environment.email_issuer` names the service whose word counts; without one, no rule.
 */
export const emailCheckTable = `CREATE TABLE IF NOT EXISTS shared_email_checks (
  principal TEXT PRIMARY KEY, email TEXT, issuer TEXT, sub TEXT, token TEXT,
  until INTEGER NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0, refused_at INTEGER)`;

/** How long access outlives the last time the sign-in service listed the address. */
export const EMAIL_CHECK_LIFETIME_MS = 72 * 3_600_000;

export interface EmailIdentity {
  readonly email: string;
  readonly iss: string;
  readonly sub: string;
  readonly check?: string | undefined;
}

export interface EmailCheckRow {
  readonly principal: string;
  readonly email: string | null;
  readonly issuer: string | null;
  readonly sub: string | null;
  readonly token: string | null;
  readonly until: number;
  readonly refused_at: number | null;
}

/**
 * `confirmed` is checked again by itself. `due` still has access, and `held` has none until its
 * person confirms their email. `refused` has none until the sign-in service lists them again.
 */
export type EmailStanding = "confirmed" | "due" | "held" | "refused";

export const standingOf = (
  row: EmailCheckRow | undefined,
  issuer: string,
  now: number,
): EmailStanding => {
  if (row === undefined) return "held";
  if (row.refused_at !== null) return "refused";
  if (row.until <= now) return "held";
  return row.token !== null && row.issuer === issuer ? "confirmed" : "due";
};

/**
 * Whether what someone started may go on without them. An outage of the sign-in service alone stops
 * nothing, but it takes an email that this service is still asked about.
 */
export const mayWork = (row: EmailCheckRow | undefined, issuer: string, now: number) =>
  row !== undefined &&
  row.refused_at === null &&
  (row.until > now || (row.token !== null && row.issuer === issuer));

export const readCheck = (sql: SqlClient.SqlClient, principal: string) =>
  Effect.map(
    sql<EmailCheckRow>`SELECT * FROM shared_email_checks WHERE principal = ${principal}`,
    ([row]) => row,
  );

/** Whether a new device needs an email first: only while the rule is on, and never the owner's. */
export const needsEmail = Effect.fn("EmailRule.needsEmail")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
) {
  if (id === OWNER_MEMBER_ID) return { needed: false, email: null };
  const [rule] = yield* sql<{
    email_issuer: string | null;
  }>`SELECT email_issuer FROM shared_environment`;
  if (rule === undefined || rule.email_issuer === null) return { needed: false, email: null };
  const row = yield* readCheck(sql, `member:${id}`);
  const standing = standingOf(row, rule.email_issuer, yield* Clock.currentTimeMillis);
  return { needed: standing !== "confirmed", email: row?.email ?? null };
});

/** Whether another person here already signs in with this address. */
export const isTaken = Effect.fn("EmailRule.isTaken")(function* (
  sql: SqlClient.SqlClient,
  email: string,
  id: MemberId,
) {
  const rows = yield* sql`SELECT 1 FROM shared_members m
    LEFT JOIN shared_grants g ON g.member_id = m.id AND g.revoked_at IS NULL
    LEFT JOIN shared_email_checks c ON c.principal = 'member:' || m.id
    WHERE m.removed = 0 AND m.id != ${id}
      AND (g.require_email = ${email} OR g.verified_email = ${email} OR c.email = ${email})`;
  return rows.length > 0;
});

/** The caller holds the transaction that let them in. */
export const recordEmail = Effect.fn("EmailRule.record")(function* (
  sql: SqlClient.SqlClient,
  principal: string,
  identity: EmailIdentity,
) {
  const now = yield* Clock.currentTimeMillis;
  yield* sql`INSERT INTO shared_email_checks (principal, email, issuer, sub, token, until, checked_at)
    VALUES (${principal}, ${identity.email}, ${identity.iss}, ${identity.sub},
      ${identity.check ?? null}, ${now + EMAIL_CHECK_LIFETIME_MS}, ${now})
    ON CONFLICT (principal) DO UPDATE SET email = excluded.email, issuer = excluded.issuer,
      sub = excluded.sub, token = excluded.token, until = excluded.until,
      checked_at = excluded.checked_at, refused_at = NULL`;
});

export const forgetEmail = (sql: SqlClient.SqlClient, principal: string) =>
  sql`DELETE FROM shared_email_checks WHERE principal = ${principal}`;

/** Everyone but the owner who has been in this commons, with what is known about their email. */
export const joinedPeople = (sql: SqlClient.SqlClient) =>
  sql<EmailCheckRow & { readonly name: string }>`
    SELECT p.principal, p.name, c.email, c.issuer, c.sub, c.token,
      COALESCE(c.until, 0) AS until, c.refused_at
    FROM (
      SELECT 'member:' || m.id AS principal, m.name FROM shared_members m
        LEFT JOIN shared_grants g ON g.member_id = m.id
        WHERE m.removed = 0 AND m.id != ${OWNER_MEMBER_ID} AND (g.state = 'active'
          OR EXISTS (SELECT 1 FROM auth_sessions s
            WHERE s.subject = 'member:' || m.id AND s.revoked_at IS NULL)
          OR EXISTS (SELECT 1 FROM shared_link_sessions l JOIN auth_sessions s
            ON s.session_id = l.session_id WHERE l.member_id = m.id AND s.revoked_at IS NULL))
      UNION ALL
      SELECT 'invited:' || p.person_id, p.name FROM shared_thread_people p
        WHERE p.verified_sub IS NOT NULL AND EXISTS (SELECT 1 FROM shared_thread_invites i
          WHERE i.person_id = p.person_id AND i.revoked_at IS NULL)
    ) p LEFT JOIN shared_email_checks c ON c.principal = p.principal`;
