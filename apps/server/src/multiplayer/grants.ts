// oxlint-disable-next-line effecttsgo/node-builtin-import -- Grant and person IDs use the same random source as existing member IDs.
import * as NodeCrypto from "node:crypto";
import {
  AuthDiagnosticsReadScope,
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID, type MemberName } from "@t3tools/contracts/multiplayer";
import { inviteTokenHash, type parseMemberGrant } from "@t3tools/shared/memberIdentity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

/** Everything needed to work together, and nothing that configures or shares the environment. */
export const MEMBER_SCOPES: ReadonlyArray<AuthEnvironmentScope> = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
];

export const grantTables = [
  `CREATE TABLE IF NOT EXISTS shared_grants (
    grant_id TEXT PRIMARY KEY, member_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL,
    invite_token_hash TEXT UNIQUE, invite_expires_at TEXT, invite_consumed_at TEXT,
    require_email TEXT, require_key INTEGER NOT NULL, verified_email_issuer TEXT,
    verified_email_sub TEXT, verified_email TEXT, membership_expires_at TEXT,
    created_at TEXT NOT NULL, revoked_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS shared_grant_keys (
    grant_id TEXT NOT NULL, member_id TEXT NOT NULL, key_id TEXT NOT NULL, source TEXT NOT NULL,
    label TEXT, added_at TEXT NOT NULL, revoked_at TEXT, PRIMARY KEY(grant_id,key_id))`,
  `CREATE INDEX IF NOT EXISTS shared_keys_by_id ON shared_grant_keys(key_id) WHERE revoked_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS shared_grant_nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS shared_grant_pairings (pairing_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, key_id TEXT, expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS shared_grant_sessions (session_id TEXT PRIMARY KEY REFERENCES auth_sessions(session_id) ON DELETE CASCADE, grant_id TEXT NOT NULL, key_id TEXT)`,
  // Addresses that people here had before `t3 commons-sign-in` gave them another.
  `CREATE TABLE IF NOT EXISTS shared_replaced_emails (email TEXT PRIMARY KEY)`,
];

export type GrantInput = Omit<ReturnType<typeof parseMemberGrant>, "keys"> & {
  readonly keys: ReadonlyArray<string>;
  readonly membershipExpiresAt?: string;
};

export class AdmissionDenied extends Schema.TaggedError<AdmissionDenied>()("AdmissionDenied", {
  required: Schema.optionalKey(Schema.Literals(["email", "key"])),
  problem: Schema.optionalKey(Schema.Literals(["not_invited", "link_invalid", "other_person"])),
}) {}

export const isAdmissionDenied = Schema.is(AdmissionDenied);

export const addGrant = Effect.fn("SharedGrants.add")(function* (
  sql: SqlClient.SqlClient,
  memberId: MemberId,
  input: GrantInput,
  token?: string,
) {
  if (!token && !input.email && !input.keys.length) return yield* new AdmissionDenied();
  const now = yield* DateTime.now;
  const created = DateTime.formatIso(now);
  const membership =
    input.membershipExpiresAt === undefined
      ? null
      : Option.getOrNull(DateTime.make(input.membershipExpiresAt));
  if (
    input.membershipExpiresAt !== undefined &&
    (!membership || membership.epochMilliseconds <= now.epochMilliseconds)
  )
    return yield* new AdmissionDenied();
  const expires = token ? DateTime.formatIso(DateTime.add(now, { days: 1 })) : null;
  const grantId = NodeCrypto.randomBytes(16).toString("hex");
  yield* sql`INSERT INTO shared_grants
    (grant_id,member_id,state,invite_token_hash,invite_expires_at,require_email,require_key,membership_expires_at,created_at)
    VALUES (${grantId},${memberId},'pending',${token ? inviteTokenHash(token) : null},${expires},${input.email},
    ${input.keys.length ? 1 : 0},${membership ? DateTime.formatIso(membership) : null},${created})`;
  for (const key of new Set(input.keys)) {
    yield* sql`INSERT INTO shared_grant_keys(grant_id,member_id,key_id,source,added_at)
      VALUES(${grantId},${memberId},${key},'preconfigured',${created})`;
  }
  return expires;
});

/** Who here can still get in with this email. Removed and expired people cannot. */
export const emailHolder = Effect.fn("SharedGrants.emailHolder")(function* (
  sql: SqlClient.SqlClient,
  email: string,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  // An older commons may have two. This is the one that `admit` lets in.
  const [holder] = yield* sql<{
    name: string;
    state: string;
  }>`SELECT m.name,g.state FROM shared_members m JOIN shared_grants g ON g.member_id=m.id
    WHERE COALESCE(g.verified_email,g.require_email)=${email} AND g.revoked_at IS NULL AND m.removed=0
      AND (g.membership_expires_at IS NULL OR g.membership_expires_at>${now})
    ORDER BY g.state='active' DESC, g.created_at, g.rowid LIMIT 1`;
  return holder;
});

/** The email each person here signs in with, for the list of people. */
export const memberEmails = Effect.fn("SharedGrants.memberEmails")(function* (
  sql: SqlClient.SqlClient,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const rows = yield* sql<{
    member_id: MemberId;
    email: string;
  }>`SELECT m.id AS member_id,COALESCE(g.verified_email,g.require_email) AS email
    FROM shared_members m JOIN shared_grants g ON g.member_id=m.id
    WHERE COALESCE(g.verified_email,g.require_email) IS NOT NULL AND g.revoked_at IS NULL AND m.removed=0
      AND (g.membership_expires_at IS NULL OR g.membership_expires_at>${now})`;
  return new Map(rows.map((row) => [row.member_id, row.email]));
});

export const provision = Effect.fn("SharedGrants.provision")(function* (
  sql: SqlClient.SqlClient,
  owner: ReadonlyArray<string>,
  allowed: ReadonlyArray<GrantInput>,
  ownerEmail: string | null = null,
) {
  if (
    (owner.length || ownerEmail) &&
    !(yield* sql`SELECT 1 FROM shared_grants WHERE member_id=${OWNER_MEMBER_ID}`).length
  )
    yield* addGrant(sql, OWNER_MEMBER_ID, { name: "Owner", keys: owner, email: ownerEmail });
  let replaced = 0;
  for (const entry of allowed) {
    // An old list must not invite whoever has an address by now that someone here gave up.
    if ((yield* sql`SELECT 1 FROM shared_replaced_emails WHERE email=${entry.email}`).length) {
      replaced += 1;
      continue;
    }
    // Removed people are tombstones too. A changed name or reordered key set must not undo removal.
    // Both emails count: someone's may have changed at the service since the invitation.
    const existing =
      yield* sql`SELECT 1 FROM shared_grants g JOIN shared_members m ON g.member_id=m.id
      WHERE m.name=${entry.name} OR g.require_email=${entry.email}
        OR (g.require_email IS NOT NULL AND g.verified_email=${entry.email}) OR EXISTS(
        SELECT 1 FROM shared_grant_keys k WHERE k.grant_id=g.grant_id AND ${sql.in("k.key_id", entry.keys)})`;
    if (existing.length) continue;
    const id = MemberId.make("m" + NodeCrypto.randomBytes(16).toString("hex"));
    yield* sql`INSERT INTO shared_members(id,name) VALUES(${id},${entry.name})`;
    yield* addGrant(sql, id, entry);
  }
  if (replaced > 0) {
    yield* Effect.logWarning(
      "--allow or --allow-file names an email that t3 commons-sign-in replaced. It was skipped.",
    );
  }
});

/** People added by older builds have no grant. Theirs is active, as without one they were in. */
const ensureGrant = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, id: MemberId) {
  const added = yield* sql<{
    grant_id: string;
  }>`INSERT OR IGNORE INTO shared_grants (grant_id,member_id,state,require_key,created_at)
    VALUES (${NodeCrypto.randomBytes(16).toString("hex")},${id},'active',0,
      ${DateTime.formatIso(yield* DateTime.now)}) RETURNING grant_id`;
  return added[0]?.grant_id;
});

/** Notes an email of someone who stays in, where only the old list of checks had it. */
export const keepEmail = Effect.fn("SharedGrants.keepEmail")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
  email: string,
) {
  const added = yield* ensureGrant(sql, id);
  yield* sql`UPDATE shared_grants SET verified_email=${email} WHERE member_id=${id}`;
  // A session of someone with a grant counts only if it came by that grant.
  if (added !== undefined) {
    yield* sql`INSERT INTO shared_grant_sessions (session_id,grant_id)
      SELECT session_id,${added} FROM auth_sessions
      WHERE subject=${`member:${id}`} AND revoked_at IS NULL`;
  }
});

/**
 * Leaves someone one way back: their email, and their key where they need one. Without an email
 * there is none, until `replaceEmail` gives them one. The caller ends their sessions and codes.
 */
export const shutOut = Effect.fn("SharedGrants.shutOut")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
  email: string | null,
) {
  yield* ensureGrant(sql, id);
  yield* sql`UPDATE shared_grants SET require_email=${email},
    state=${email === null ? "revoked" : "pending"},
    revoked_at=${email === null ? DateTime.formatIso(yield* DateTime.now) : null},
    verified_email_issuer=NULL, verified_email_sub=NULL, verified_email=NULL,
    invite_token_hash=NULL, invite_expires_at=NULL, invite_consumed_at=NULL WHERE member_id=${id}`;
});

/**
 * From now on this email finds someone who belongs here, once, as if they had just been invited with
 * it. A one-time link they have not used ends. Recorded keys stay: a link made with one ends with it.
 * The caller holds a transaction.
 */
export const replaceEmail = Effect.fn("SharedGrants.replaceEmail")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
  change: {
    readonly email: string | null;
    /** The account they have at the service goes on being theirs. */
    readonly keepsAccount: boolean;
  },
) {
  yield* sql`INSERT OR IGNORE INTO shared_replaced_emails (email)
    SELECT email FROM (
      SELECT require_email AS email FROM shared_grants WHERE member_id=${id}
      UNION SELECT verified_email FROM shared_grants WHERE member_id=${id}
    ) WHERE email IS NOT NULL AND email IS NOT ${change.email}`;
  yield* ensureGrant(sql, id);
  // With an email, someone `shutOut` left without a way back has one.
  yield* sql`UPDATE shared_grants SET require_email=${change.email},
    invite_token_hash=NULL, invite_expires_at=NULL, invite_consumed_at=NULL,
    state=CASE WHEN state='revoked' AND ${change.email} IS NOT NULL THEN 'pending' ELSE state END,
    revoked_at=CASE WHEN ${change.email} IS NOT NULL THEN NULL ELSE revoked_at END
    WHERE member_id=${id}`;
  if (!change.keepsAccount) {
    yield* sql`UPDATE shared_grants SET verified_email_issuer=NULL, verified_email_sub=NULL,
      verified_email=NULL WHERE member_id=${id}`;
  }
});

export const revokeGrants = Effect.fn("SharedGrants.revoke")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`UPDATE shared_grants SET state='revoked', revoked_at=${now} WHERE member_id=${id} AND revoked_at IS NULL`;
  yield* sql`UPDATE shared_grant_keys SET revoked_at=${now} WHERE member_id=${id} AND revoked_at IS NULL`;
});

// Only an owner may replace a pending secret. Pending factor grants return a
// routing marker so the first device goes through enrollment; once active, a
// member's devices or vouched hub can pair directly via `pairingFor`.
export const enrollmentLink = Effect.fn("SharedGrants.enrollmentLink")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
  manager: boolean,
) {
  const now = yield* DateTime.now;
  const [grant] = yield* sql<{
    state: string;
    invite_token_hash: string | null;
    require_key: number;
    require_email: string | null;
  }>`SELECT state, invite_token_hash, require_key, require_email FROM shared_grants
    WHERE member_id=${id} AND state IN ('pending','active') AND revoked_at IS NULL AND (membership_expires_at IS NULL OR membership_expires_at>${DateTime.formatIso(now)})`;
  if (!grant || grant.state === "active") return;
  // Without a secret, an email or a key, `replaceEmail` ended the link of someone who never joined.
  if (grant.invite_token_hash || (!grant.require_email && !grant.require_key)) {
    if (!manager) return yield* new AdmissionDenied();
    const token =
      (grant.require_email ? "z3e_" : "z3i_") + NodeCrypto.randomBytes(32).toString("base64url");
    const expiresAt = DateTime.formatIso(DateTime.add(now, { days: 1 }));
    const rotated =
      yield* sql`UPDATE shared_grants SET invite_token_hash=${inviteTokenHash(token)},invite_expires_at=${expiresAt}
      WHERE member_id=${id} AND state='pending' AND revoked_at IS NULL AND invite_token_hash IS ${grant.invite_token_hash} RETURNING grant_id`;
    if (!rotated.length) return yield* new AdmissionDenied();
    return { token, expiresAt };
  }
  return { token: "z3m_auto" };
});

export const revokeKey = Effect.fn("SharedGrants.revokeKey")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
  key: string,
) {
  const [removed] = yield* sql<{
    grant_id: string;
  }>`UPDATE shared_grant_keys SET revoked_at=${DateTime.formatIso(yield* DateTime.now)}
    WHERE member_id=${id} AND key_id=${key} AND revoked_at IS NULL AND EXISTS(
      SELECT 1 FROM shared_grants g WHERE g.member_id=${id} AND g.revoked_at IS NULL AND
        (g.require_key=0 OR EXISTS(SELECT 1 FROM shared_grant_keys k WHERE k.member_id=${id} AND k.key_id!=${key} AND k.revoked_at IS NULL)))
    RETURNING grant_id`;
  // A previous attempt may have committed the key removal before session cleanup finished.
  const grant =
    removed ??
    (yield* sql<{
      grant_id: string;
    }>`SELECT grant_id FROM shared_grant_keys WHERE member_id=${id} AND key_id=${key} AND revoked_at IS NOT NULL`)[0];
  if (!grant) return yield* new AdmissionDenied();
  const sessions = yield* sql<{
    session_id: AuthSessionId;
  }>`SELECT session_id FROM shared_grant_sessions WHERE grant_id=${grant.grant_id} AND key_id=${key}`;
  const pairings = yield* sql<{
    pairing_id: string;
  }>`SELECT pairing_id FROM shared_grant_pairings WHERE grant_id=${grant.grant_id} AND key_id=${key}`;
  return { sessions, pairings };
});

export const authorizeDeviceLink = Effect.fn("SharedGrants.authorizeDeviceLink")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const blocked = yield* sql`SELECT 1 FROM shared_grants WHERE member_id=${id} AND
    (state!='active' OR revoked_at IS NOT NULL OR membership_expires_at<=${now})`;
  if (blocked.length) return yield* new AdmissionDenied();
});

/** Binds a pairing link minted for an already-active member to their grant, if they have one. */
export const bindActiveGrantPairing = Effect.fn("SharedGrants.bindActiveGrantPairing")(function* (
  sql: SqlClient.SqlClient,
  memberId: MemberId,
  pairingId: string,
  expiresAt: string,
  keyId?: string,
) {
  const [grant] = yield* sql<{
    grant_id: string;
  }>`SELECT grant_id FROM shared_grants WHERE member_id=${memberId}`;
  if (!grant) return;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`DELETE FROM shared_grant_pairings WHERE expires_at<=${now}`;
  const bound = yield* sql`INSERT INTO shared_grant_pairings(pairing_id,grant_id,key_id,expires_at)
    SELECT ${pairingId},grant_id,${keyId ?? null},${expiresAt}
    FROM shared_grants WHERE grant_id=${grant.grant_id} AND state='active' AND revoked_at IS NULL
      AND (${keyId ?? null} IS NULL OR EXISTS (SELECT 1 FROM shared_grant_keys
        WHERE grant_id=${grant.grant_id} AND key_id=${keyId ?? null} AND revoked_at IS NULL))
      AND (membership_expires_at IS NULL OR membership_expires_at>${now})
    RETURNING pairing_id`;
  if (!bound.length) return yield* new AdmissionDenied();
});

/** A challenge or sign-in is answered once. */
export const reserveNonce = Effect.fn("SharedGrants.reserveNonce")(function* (
  sql: SqlClient.SqlClient,
  { nonce, exp }: { readonly nonce: string; readonly exp: number },
) {
  const now = (yield* DateTime.now).epochMilliseconds;
  if (exp <= now) return yield* new AdmissionDenied();
  yield* sql`DELETE FROM shared_grant_nonces WHERE expires_at<=${now}`;
  if (
    !(yield* sql`INSERT OR IGNORE INTO shared_grant_nonces VALUES(${nonce},${exp}) RETURNING nonce`)
      .length
  )
    return yield* new AdmissionDenied();
});

/** Whom a sign-in service named. */
export interface SignedInAccount {
  readonly issuer: string;
  readonly subject: string;
  /** Only one the service vouches for. */
  readonly email: string | undefined;
}

/**
 * Lets in whom a one-time link, an account or a key names, in that order. An email only finds people
 * without an account. Everything a membership requires is asked for each time and has to fit that one
 * person. The caller's transaction is rolled back when this fails, so a refusal spends nothing.
 */
export const admit = Effect.fn("SharedGrants.admit")(function* (
  sql: SqlClient.SqlClient,
  proofs: {
    readonly token?: string | undefined;
    readonly key?: string | undefined;
    readonly account?: SignedInAccount | undefined;
  },
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const { account, key, token } = proofs;
  const { issuer = null, subject = null, email } = account ?? {};
  const tokenHash = token === undefined ? null : inviteTokenHash(token);
  // Older commons may have the same email twice. The first of them is that person.
  const people = yield* sql<{
    id: MemberId;
    name: typeof MemberName.Type;
    grant_id: string;
    state: string;
    require_key: number;
    require_email: string | null;
    verified_email: string | null;
    invite_token_hash: string | null;
    membership_expires_at: string | null;
    account: string | null;
    key_id: string | null;
    is_linked: number | null;
  }>`SELECT m.id,m.name,g.grant_id,g.state,g.require_key,g.require_email,g.verified_email,
      g.invite_token_hash,g.membership_expires_at,k.key_id,
      CASE WHEN g.verified_email_issuer=${issuer} THEN g.verified_email_sub END AS account,
      (g.state='pending' AND g.invite_token_hash=${tokenHash} AND g.invite_consumed_at IS NULL
        AND g.invite_expires_at>${now}) AS is_linked
    FROM shared_grants g JOIN shared_members m ON m.id=g.member_id
    LEFT JOIN shared_grant_keys k ON k.grant_id=g.grant_id AND k.key_id=${key ?? null} AND k.revoked_at IS NULL
    WHERE m.removed=0 AND g.state IN ('pending','active') AND g.revoked_at IS NULL
      AND (g.membership_expires_at IS NULL OR g.membership_expires_at>${now})
    ORDER BY g.state='active' DESC, g.created_at, g.rowid`;
  type Person = (typeof people)[number];

  const known = account && people.find((person) => person.account === subject);
  const hasEmail = (person: Person) =>
    email !== undefined && (person.require_email ?? person.verified_email) === email;
  /** A one-time link that nobody used yet is asked for too. */
  const needsNoLink = (person: Person) =>
    person.invite_token_hash === null || person.state === "active";
  const found =
    token !== undefined
      ? people.filter((person) => person.is_linked === 1)
      : account === undefined
        ? people.filter(
            (person) => person.require_key === 1 && person.key_id !== null && needsNoLink(person),
          )
        : known
          ? [known]
          : people.filter(
              (person) => person.account === null && hasEmail(person) && needsNoLink(person),
            );
  const [first] = found;
  if (first === undefined) {
    return yield* new AdmissionDenied({
      problem: token === undefined ? "not_invited" : "link_invalid",
    });
  }
  const missing = (person: Person) =>
    person.require_email !== null && account === undefined
      ? "email"
      : person.require_key === 1 && person.key_id === null
        ? "key"
        : undefined;
  const complete = found.filter((person) => missing(person) === undefined);
  // A key alone that fits several people names none of them.
  const person = account !== undefined || complete.length === 1 ? complete[0] : undefined;

  const others = people.filter((other) => !found.includes(other));
  if (account !== undefined) {
    const isAccountOf =
      known === first ||
      // Found by that email, or by a link that may have been for anyone.
      (known === undefined &&
        first.account === null &&
        email !== undefined &&
        (token === undefined ||
          ((first.require_email ?? email) === email &&
            !others.some((other) => [other.require_email, other.verified_email].includes(email)))));
    if (!isAccountOf || others.some((other) => other.key_id !== null)) {
      return yield* new AdmissionDenied({ problem: "other_person" });
    }
  }
  if (person === undefined) {
    const required = found.length === 1 || account !== undefined ? missing(first) : undefined;
    const isRefused = required === "key" && key !== undefined && account === undefined;
    return yield* new AdmissionDenied(required === undefined || isRefused ? {} : { required });
  }

  // The list of people shows the email they have now. `require_email` stays as invited, or the next
  // start with the same `--allow` would invite whoever has the old address by then.
  yield* sql`UPDATE shared_grants SET state='active',
    invite_consumed_at=COALESCE(invite_consumed_at,${token === undefined ? null : now}),
    verified_email_issuer=COALESCE(${issuer},verified_email_issuer),
    verified_email_sub=COALESCE(${subject},verified_email_sub),
    verified_email=COALESCE(${email ?? null},verified_email) WHERE grant_id=${person.grant_id}`;
  if (key !== undefined && person.key_id === null) {
    const added =
      yield* sql`INSERT OR IGNORE INTO shared_grant_keys(grant_id,member_id,key_id,source,added_at)
      VALUES(${person.grant_id},${person.id},${key},'enrolled',${now}) RETURNING key_id`;
    if (!added.length) return yield* new AdmissionDenied();
  }
  return {
    memberId: person.id,
    memberName: person.name,
    grantId: person.grant_id,
    endsAt:
      person.membership_expires_at === null
        ? Infinity
        : DateTime.makeUnsafe(person.membership_expires_at).epochMilliseconds,
  };
});

export const sessionGrant = Effect.fn("SharedGrants.session")(function* (
  sql: SqlClient.SqlClient,
  subject: string,
  now: DateTime.DateTime,
  source: { pairingId: string | null } | { sessionId: string },
) {
  const issuance = "pairingId" in source;
  const [row] = yield* sql<{
    grant_id: string;
    state: string;
    revoked_at: string | null;
    membership_expires_at: string | null;
    key_id: string | null;
    blocked: number;
    bound: string | null;
    require_email: string | null;
    require_key: number;
  }>`SELECT g.*, b.key_id,b.grant_id AS bound, (b.key_id IS NOT NULL AND k.key_id IS NULL) AS blocked
    FROM shared_grants g LEFT JOIN ${
      issuance
        ? sql`shared_grant_pairings b ON b.pairing_id=${source.pairingId}`
        : sql`shared_grant_sessions b ON b.session_id=${source.sessionId}`
    } AND b.grant_id=g.grant_id
    LEFT JOIN shared_grant_keys k ON k.grant_id=g.grant_id AND k.key_id=b.key_id AND k.revoked_at IS NULL
    WHERE g.member_id=${subject.slice("member:".length)}`;
  // People added by older builds have no grant and keep ordinary pairing semantics.
  if (!row) return undefined;
  const expires =
    row.membership_expires_at === null ? undefined : DateTime.makeUnsafe(row.membership_expires_at);
  if (
    row.state !== "active" ||
    row.revoked_at ||
    row.blocked ||
    (expires && expires.epochMilliseconds <= now.epochMilliseconds) ||
    (!row.bound && (!issuance || row.require_email || row.require_key))
  )
    return yield* new AdmissionDenied();
  return { id: row.grant_id, key: row.key_id, expires };
});
