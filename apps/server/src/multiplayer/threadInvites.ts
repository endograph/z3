// oxlint-disable-next-line effecttsgo/node-builtin-import -- Invitation and person IDs use the same random source as member IDs.
import * as NodeCrypto from "node:crypto";

import { AuthThreadWatchScope, PAIRING_CODE_ALPHABET } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MemberId,
  type MemberName,
  type NormalizedEmail,
  type ThreadAccessEntry,
  type ThreadInviteContact,
} from "@t3tools/contracts/multiplayer";
import { threadInviteToken } from "@t3tools/shared/remote";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { type EmailIdentity, forgetEmail, recordEmail } from "./emailRule.ts";
import { AdmissionDenied, reserveNonce, sessionGrant } from "./grants.ts";

/**
 * People invited to single threads. They are not members: their sessions have a subject, a scope
 * and an RPC server of their own, and what they may read is asked of these tables each time.
 */
export const inviteTables = [
  `CREATE TABLE IF NOT EXISTS shared_thread_people (
    person_id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    verified_issuer TEXT, verified_sub TEXT)`,
  `CREATE TABLE IF NOT EXISTS shared_thread_invites (
    invite_id TEXT PRIMARY KEY, person_id TEXT NOT NULL, thread_id TEXT NOT NULL,
    created_at TEXT NOT NULL, opened_at TEXT, revoked_at TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS shared_thread_invites_live
    ON shared_thread_invites (person_id, thread_id) WHERE revoked_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS shared_thread_follow_codes (
    code_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS shared_thread_follow_sessions (
    session_id TEXT PRIMARY KEY, person_id TEXT NOT NULL)`,
];

const INVITED_PREFIX = "invited:";

/** The whole subject is the id, so it can never equal a member's. */
export const invitedId = (personId: string) => MemberId.make(INVITED_PREFIX + personId);
export const isInvitedId = (id: string) => id.startsWith(INVITED_PREFIX);

/** Either sign is enough to keep a session from being taken for the owner's. */
export const isInvitedSession = (session: {
  readonly subject: string;
  readonly scopes: ReadonlyArray<string>;
}) => isInvitedId(session.subject) || session.scopes.includes(AuthThreadWatchScope);

/** Sessions that stand for one person, and end with what that person was given. */
export const isPersonSubject = (subject: string | undefined): subject is string =>
  subject !== undefined && (subject.startsWith("member:") || isInvitedId(subject));

/** Checked in the transaction that issues or renews, so a removal cannot be outrun. */
export const personGrant = Effect.fn("ThreadInvites.personGrant")(function* (
  sql: SqlClient.SqlClient,
  ...[subject, now, source]: Parameters<typeof sessionGrant> extends [unknown, ...infer Rest]
    ? Rest
    : never
) {
  if (!isInvitedId(subject)) return yield* sessionGrant(sql, subject, now, source);
  if (!(yield* isInvited(sql, subject))) return yield* new AdmissionDenied();
  return undefined;
});

const personIdOf = (id: string) => id.slice(INVITED_PREFIX.length);
const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
const randomId = () => NodeCrypto.randomBytes(32).toString("base64url");

/** Whether they are invited to anything, archived threads included. */
export const isInvited = (sql: SqlClient.SqlClient, id: string) =>
  Effect.map(
    sql`SELECT 1 FROM shared_thread_invites
      WHERE person_id = ${personIdOf(id)} AND revoked_at IS NULL LIMIT 1`,
    (rows) => rows.length > 0,
  );

export const anyoneInvited = (sql: SqlClient.SqlClient) =>
  Effect.map(
    sql`SELECT 1 FROM shared_thread_invites WHERE revoked_at IS NULL LIMIT 1`,
    (rows) => rows.length > 0,
  );

/** The threads they can read now. An archived or deleted one is out of reach. */
export const invitedThreads = (sql: SqlClient.SqlClient, id: string) =>
  Effect.map(
    sql<{ thread_id: string }>`SELECT i.thread_id FROM shared_thread_invites i
      JOIN orchestration_v2_projection_threads t ON t.thread_id = i.thread_id
      WHERE i.person_id = ${personIdOf(id)} AND i.revoked_at IS NULL
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      ORDER BY i.created_at, i.invite_id`,
    (rows) => rows.map((row) => ThreadId.make(row.thread_id)),
  );

/** The caller holds a transaction. Undefined for a thread nobody can be invited to. */
export const invite = Effect.fn("ThreadInvites.invite")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: ThreadId;
    readonly name: typeof MemberName.Type;
    readonly email: typeof NormalizedEmail.Type;
  },
) {
  const thread = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads
    WHERE thread_id = ${input.threadId} AND archived_at IS NULL AND deleted_at IS NULL`;
  if (thread.length === 0) return undefined;
  const now = yield* nowIso;
  const [person] = yield* sql<{ person_id: string }>`
    INSERT INTO shared_thread_people (person_id, email, name)
    VALUES (${NodeCrypto.randomBytes(16).toString("hex")}, ${input.email}, ${input.name})
    ON CONFLICT (email) DO UPDATE SET name = excluded.name RETURNING person_id`;
  const personId = person!.person_id;
  // Someone let in anew proves who they are anew, also from another account with that email.
  if (!(yield* isInvited(sql, invitedId(personId)))) {
    yield* sql`UPDATE shared_thread_people SET verified_issuer = NULL, verified_sub = NULL
      WHERE person_id = ${personId}`;
  }
  const inviteId = randomId();
  // Someone who already signed in here sees the thread at once.
  yield* sql`INSERT INTO shared_thread_invites (invite_id, person_id, thread_id, created_at, opened_at)
    SELECT ${inviteId}, person_id, ${input.threadId}, ${now},
      CASE WHEN verified_sub IS NULL THEN NULL ELSE ${now} END
    FROM shared_thread_people WHERE person_id = ${personId}
    ON CONFLICT DO NOTHING`;
  const [live] = yield* sql<{ invite_id: string }>`SELECT invite_id FROM shared_thread_invites
    WHERE person_id = ${personId} AND thread_id = ${input.threadId} AND revoked_at IS NULL`;
  return { inviteId: live!.invite_id, token: threadInviteToken(live!.invite_id) };
});

export const inviteLink = (sql: SqlClient.SqlClient, inviteId: string) =>
  Effect.map(
    sql`SELECT 1 FROM shared_thread_invites WHERE invite_id = ${inviteId} AND revoked_at IS NULL`,
    (rows) => (rows.length === 0 ? undefined : { token: threadInviteToken(inviteId) }),
  );

/** `isLast` says that nothing is left, so their sessions have to end. */
export const removeInvite = Effect.fn("ThreadInvites.remove")(function* (
  sql: SqlClient.SqlClient,
  inviteId: string,
) {
  const [removed] = yield* sql<{ person_id: string; thread_id: string }>`
    UPDATE shared_thread_invites SET revoked_at = ${yield* nowIso}
    WHERE invite_id = ${inviteId} AND revoked_at IS NULL RETURNING person_id, thread_id`;
  if (removed === undefined) return undefined;
  const id = invitedId(removed.person_id);
  yield* sql`DELETE FROM thread_watches
    WHERE member_id = ${id} AND thread_id = ${removed.thread_id}`;
  const isLast = !(yield* isInvited(sql, id));
  if (isLast) {
    yield* sql`DELETE FROM shared_thread_follow_codes WHERE person_id = ${removed.person_id}`;
    yield* forgetEmail(sql, id);
  }
  return { id, threadId: ThreadId.make(removed.thread_id), isLast };
});

/**
 * Lets someone in who proved an email, by the invitation their link names. The email alone never
 * selects one: it may belong to a member too. The caller holds a transaction.
 */
export const admitInvited = Effect.fn("ThreadInvites.admit")(function* (
  sql: SqlClient.SqlClient,
  proof: {
    readonly token: string;
    readonly nonce: string;
    readonly exp: number;
    readonly identity: EmailIdentity | undefined;
  },
) {
  yield* reserveNonce(sql, proof);
  const { identity } = proof;
  if (identity === undefined) return yield* new AdmissionDenied({ required: "email" });
  const rows = yield* sql<{
    invite_id: string;
    person_id: string;
    thread_id: string;
    name: typeof MemberName.Type;
  }>`SELECT i.invite_id, i.person_id, i.thread_id, p.name FROM shared_thread_invites i
    JOIN shared_thread_people p ON p.person_id = i.person_id
    WHERE i.revoked_at IS NULL AND p.email = ${identity.email}
      AND (p.verified_sub IS NULL OR p.verified_issuer != ${identity.iss}
        OR p.verified_sub = ${identity.sub})`;
  const found = rows.find((row) => threadInviteToken(row.invite_id) === proof.token);
  if (found === undefined) return yield* new AdmissionDenied();
  yield* sql`UPDATE shared_thread_people
    SET verified_issuer = ${identity.iss}, verified_sub = ${identity.sub}
    WHERE person_id = ${found.person_id}`;
  yield* recordEmail(sql, invitedId(found.person_id), identity);
  yield* sql`UPDATE shared_thread_invites SET opened_at = ${yield* nowIso}
    WHERE person_id = ${found.person_id} AND opened_at IS NULL AND revoked_at IS NULL`;
  return {
    id: invitedId(found.person_id),
    name: found.name,
    threadId: ThreadId.make(found.thread_id),
  };
});

export const inviteEntries = (sql: SqlClient.SqlClient, withEmails: boolean) =>
  Effect.map(
    sql<{
      invite_id: string;
      thread_id: string;
      title: string;
      name: string;
      email: string;
      member_id: MemberId | null;
      created_at: string;
      opened_at: string | null;
    }>`SELECT i.invite_id, i.thread_id, t.title, p.name, p.email, i.created_at, i.opened_at,
        (SELECT m.id FROM shared_grants g JOIN shared_members m ON m.id = g.member_id
          WHERE COALESCE(g.verified_email, g.require_email) = p.email
            AND g.revoked_at IS NULL AND m.removed = 0 LIMIT 1) AS member_id
      FROM shared_thread_invites i JOIN shared_thread_people p ON p.person_id = i.person_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id = i.thread_id
      WHERE i.revoked_at IS NULL AND t.deleted_at IS NULL ORDER BY i.created_at, i.invite_id`,
    (rows) =>
      rows.map((row): ThreadAccessEntry => ({
        id: row.invite_id,
        threadId: ThreadId.make(row.thread_id),
        threadTitle: row.title,
        kind: "invited",
        name: row.name,
        ...(withEmails ? { email: row.email } : {}),
        ...(row.member_id === null ? {} : { memberId: row.member_id }),
        opened: row.opened_at !== null,
        createdAt: row.created_at,
        expiresAt: null,
      })),
  );

/** Everyone invited by email before, to a thread or to a commons. */
export const inviteContacts = (sql: SqlClient.SqlClient) =>
  sql<ThreadInviteContact>`SELECT name, email FROM shared_thread_people
    UNION SELECT m.name, COALESCE(g.verified_email, g.require_email) AS email FROM shared_grants g
      JOIN shared_members m ON m.id = g.member_id
      WHERE COALESCE(g.verified_email, g.require_email) IS NOT NULL AND m.removed = 0
        AND COALESCE(g.verified_email, g.require_email) NOT IN (SELECT email FROM shared_thread_people)
    ORDER BY name, email`;

const FOLLOW_CODE_TTL_MS = 3 * 60_000;

/** The same characters a person may type, read as `hashLinkCode` reads them. */
const newFollowCode = () =>
  Array.from({ length: 12 }, () => PAIRING_CODE_ALPHABET[NodeCrypto.randomInt(32)]).join("");

/**
 * A code that links the person's own environment to what they may read here. It is no pairing code:
 * lost track of, one of those would open every thread, and this one opens nothing.
 */
export const beginFollowLink = Effect.fn("ThreadInvites.beginFollowLink")(function* (
  sql: SqlClient.SqlClient,
  id: string,
  hash: (code: string) => string,
) {
  const now = (yield* DateTime.now).epochMilliseconds;
  const expiresAt = now + FOLLOW_CODE_TTL_MS;
  const code = newFollowCode();
  yield* sql`DELETE FROM shared_thread_follow_codes WHERE expires_at <= ${now}`;
  yield* sql`INSERT INTO shared_thread_follow_codes (code_hash, person_id, expires_at)
    VALUES (${hash(code)}, ${personIdOf(id)}, ${expiresAt})`;
  return { code, expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)) };
});

/** Uses the code up. */
export const takeFollowCode = Effect.fn("ThreadInvites.takeFollowCode")(function* (
  sql: SqlClient.SqlClient,
  codeHash: string,
) {
  const now = (yield* DateTime.now).epochMilliseconds;
  const [row] = yield* sql<{ person_id: string; expires_at: number }>`
    DELETE FROM shared_thread_follow_codes WHERE code_hash = ${codeHash} RETURNING *`;
  if (row === undefined) return undefined;
  const id = invitedId(row.person_id);
  return { id, isLive: row.expires_at > now && (yield* isInvited(sql, id)) };
});

export const bindFollowSession = (sql: SqlClient.SqlClient, sessionId: string, id: string) =>
  sql`INSERT INTO shared_thread_follow_sessions (session_id, person_id)
    VALUES (${sessionId}, ${personIdOf(id)})`;

/** Whose link a session is. The row outlives the invitation, so it never becomes an ordinary one. */
export const followerOf = (sql: SqlClient.SqlClient, sessionId: string) =>
  Effect.map(
    sql<{ person_id: string }>`SELECT person_id FROM shared_thread_follow_sessions
      WHERE session_id = ${sessionId}`,
    ([row]) => (row === undefined ? undefined : invitedId(row.person_id)),
  );

export const followSessions = (sql: SqlClient.SqlClient, id: string) =>
  Effect.map(
    sql<{ session_id: string }>`SELECT session_id FROM shared_thread_follow_sessions
      WHERE person_id = ${personIdOf(id)}`,
    (rows) => new Set(rows.map((row) => row.session_id)),
  );
