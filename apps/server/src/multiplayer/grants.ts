// oxlint-disable-next-line effecttsgo/node-builtin-import -- Grant and person IDs use the same random source as existing member IDs.
import * as NodeCrypto from "node:crypto";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID, type MemberName } from "@t3tools/contracts/multiplayer";
import { inviteTokenHash, type parseMemberGrant } from "@t3tools/shared/memberIdentity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { type EmailIdentity, isTaken, needsEmail, recordEmail } from "./emailRule.ts";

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
  // Addresses that people here had before \`t3 commons-sign-in\` gave them another.
  `CREATE TABLE IF NOT EXISTS shared_replaced_emails (email TEXT PRIMARY KEY)`,
];

export type GrantInput = Omit<ReturnType<typeof parseMemberGrant>, "keys"> & {
  readonly keys: ReadonlyArray<string>;
  readonly membershipExpiresAt?: string;
};

export class AdmissionDenied extends Schema.TaggedError<AdmissionDenied>()("AdmissionDenied", {
  required: Schema.optionalKey(Schema.Literals(["email", "key"])),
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
  // An older commons may have two. This is the one that `admit` lets in. Someone an older build
  // added has no grant, only the email they confirmed since.
  const [holder] = yield* sql<{
    name: string;
    state: string;
  }>`SELECT m.name,COALESCE(g.state,'active') AS state FROM shared_members m
    LEFT JOIN shared_grants g ON g.member_id=m.id
    LEFT JOIN shared_email_checks c ON c.principal='member:'||m.id
    WHERE COALESCE(g.verified_email,g.require_email,c.email)=${email} AND g.revoked_at IS NULL AND m.removed=0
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
  }>`SELECT m.id AS member_id,COALESCE(g.verified_email,g.require_email,c.email) AS email
    FROM shared_members m LEFT JOIN shared_grants g ON g.member_id=m.id
    LEFT JOIN shared_email_checks c ON c.principal='member:'||m.id
    WHERE COALESCE(g.verified_email,g.require_email,c.email) IS NOT NULL AND g.revoked_at IS NULL AND m.removed=0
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
    // Both emails count: at the owner's own service, someone's may have changed since the invitation.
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

/**
 * From now on this email finds someone who belongs here, once, as if they had just been invited with
 * it. Their account and any one-time link are forgotten. Recorded keys stay, since a link made with
 * one ends with it, and let nobody in by themselves. The caller holds a transaction.
 */
export const replaceEmail = Effect.fn("SharedGrants.replaceEmail")(function* (
  sql: SqlClient.SqlClient,
  id: MemberId,
  change: {
    readonly email: string | null;
    readonly keepsKey: boolean;
    /** Out until they sign in, and their schedules with them. */
    readonly isPending: boolean;
  },
) {
  yield* sql`INSERT OR IGNORE INTO shared_replaced_emails (email)
    SELECT email FROM (
      SELECT require_email AS email FROM shared_grants WHERE member_id=${id}
      UNION SELECT verified_email FROM shared_grants WHERE member_id=${id}
      UNION SELECT email FROM shared_email_checks WHERE principal=${`member:${id}`}
    ) WHERE email IS NOT NULL AND email IS NOT ${change.email}`;
  // The owner of an ordinary commons and people added in the app have none. Theirs is active, as
  // without one they were in.
  yield* sql`INSERT OR IGNORE INTO shared_grants (grant_id,member_id,state,require_key,created_at)
    VALUES (${NodeCrypto.randomBytes(16).toString("hex")},${id},'active',0,
      ${DateTime.formatIso(yield* DateTime.now)})`;
  yield* sql`UPDATE shared_grants SET require_email=${change.email},
    state=CASE WHEN ${change.isPending ? 1 : 0} THEN 'pending' ELSE state END,
    require_key=CASE WHEN ${change.keepsKey ? 1 : 0} THEN require_key ELSE 0 END,
    verified_email_issuer=NULL, verified_email_sub=NULL, verified_email=NULL,
    invite_token_hash=NULL, invite_expires_at=NULL, invite_consumed_at=NULL WHERE member_id=${id}`;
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
  if (grant.invite_token_hash) {
    if (!manager) return yield* new AdmissionDenied();
    const token =
      (grant.require_email ? "z3e_" : "z3i_") + NodeCrypto.randomBytes(32).toString("base64url");
    const expiresAt = DateTime.formatIso(DateTime.add(now, { days: 1 }));
    const rotated =
      yield* sql`UPDATE shared_grants SET invite_token_hash=${inviteTokenHash(token)},invite_expires_at=${expiresAt}
      WHERE member_id=${id} AND state='pending' AND revoked_at IS NULL AND invite_token_hash=${grant.invite_token_hash} RETURNING grant_id`;
    if (!rotated.length) return yield* new AdmissionDenied();
    return { token, expiresAt };
  }
  if (grant.require_email || grant.require_key) return { token: "z3m_auto" };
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
  isOwnerAsking = false,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const blocked = yield* sql`SELECT 1 FROM shared_grants WHERE member_id=${id} AND
    (state!='active' OR revoked_at IS NOT NULL OR membership_expires_at<=${now})`;
  if (blocked.length) return yield* new AdmissionDenied();
  // Someone with an email signs in with it, for which they need a grant. Anyone else may have lost
  // their only device, and a new one can do no more than that one before it confirms an email.
  const { needed, email } = yield* needsEmail(sql, id);
  const canSignIn =
    email !== null && (yield* sql`SELECT 1 FROM shared_grants WHERE member_id=${id}`).length > 0;
  if (needed && !(isOwnerAsking && !canSignIn))
    return yield* new AdmissionDenied({ required: "email" });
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

type Proofs = {
  readonly nonce: string;
  readonly exp: number;
  readonly token?: string | undefined;
  readonly key?: string | undefined;
  readonly identity?: EmailIdentity | undefined;
};

/** A challenge is answered once. */
export const reserveNonce = Effect.fn("SharedGrants.reserveNonce")(function* (
  sql: SqlClient.SqlClient,
  proofs: Pick<Proofs, "nonce" | "exp">,
) {
  const now = (yield* DateTime.now).epochMilliseconds;
  if (proofs.exp <= now) return yield* new AdmissionDenied();
  yield* sql`DELETE FROM shared_grant_nonces WHERE expires_at<=${now}`;
  if (
    !(yield* sql`INSERT OR IGNORE INTO shared_grant_nonces VALUES(${proofs.nonce},${proofs.exp}) RETURNING nonce`)
      .length
  )
    return yield* new AdmissionDenied();
});

// The caller holds a write transaction from nonce reservation through the grant update.
export const admit = Effect.fn("SharedGrants.admit")(function* (
  sql: SqlClient.SqlClient,
  proofs: Proofs,
) {
  const time = yield* DateTime.now;
  const now = DateTime.formatIso(time);
  yield* reserveNonce(sql, proofs);
  const { identity, key, token } = proofs;
  const matches = yield* sql<{
    id: MemberId;
    name: typeof MemberName.Type;
    grant_id: string;
    require_key: number;
    require_email: string | null;
    verified_email_issuer: string | null;
    verified_email_sub: string | null;
    verified_email: string | null;
    key_id: string | null;
  }>`SELECT m.id,m.name,g.grant_id,g.require_key,g.require_email,g.verified_email,g.verified_email_issuer,g.verified_email_sub,k.key_id
    FROM shared_grants g JOIN shared_members m ON m.id=g.member_id
    LEFT JOIN shared_grant_keys k ON k.grant_id=g.grant_id AND k.key_id=${key ?? null} AND k.revoked_at IS NULL
    WHERE m.removed=0 AND g.state IN ('pending','active') AND g.revoked_at IS NULL
      AND (g.membership_expires_at IS NULL OR g.membership_expires_at>${now})
      AND ${
        token
          ? sql`g.state='pending' AND g.invite_token_hash=${inviteTokenHash(token)} AND g.invite_consumed_at IS NULL AND g.invite_expires_at>${now}`
          : sql`(g.invite_token_hash IS NULL OR g.state='active') AND
        (COALESCE(g.require_email,g.verified_email)=${identity?.email ?? null} OR (g.require_key=1 AND k.key_id IS NOT NULL))`
      } ORDER BY g.state='active' DESC, g.created_at, g.rowid`;
  const candidates = matches.filter(
    (g) =>
      (!identity ||
        ((!g.require_email || g.require_email === identity.email) &&
          (!g.verified_email_issuer ||
            // Another service than before is one the owner moved to, and it has ids of its own.
            (g.verified_email_issuer === identity.iss
              ? g.verified_email_sub === identity.sub
              : (g.verified_email ?? g.require_email) === identity.email)))) &&
      (!g.require_key || !key || g.key_id !== null),
  );
  const complete = candidates.filter(
    (g) => (!g.require_email || identity) && (!g.require_key || g.key_id),
  );
  const [grant] = complete;
  // Older commons may have the same email twice. That is one person, so the first one is them.
  const isOnePerson =
    complete.length === 1 ||
    (identity !== undefined &&
      complete.every((g) => (g.require_email ?? g.verified_email) === identity.email));
  if (!grant || !isOnePerson) {
    const [partial] = candidates;
    if (!grant && candidates.length === 1 && partial) {
      if (partial.require_email && !identity)
        return yield* new AdmissionDenied({ required: "email" });
      if (partial.require_key && !key) return yield* new AdmissionDenied({ required: "key" });
    }
    return yield* new AdmissionDenied();
  }
  if (!identity && (yield* needsEmail(sql, grant.id)).needed)
    return yield* new AdmissionDenied({ required: "email" });
  if (identity && !grant.require_email && (yield* isTaken(sql, identity.email, grant.id)))
    return yield* new AdmissionDenied();
  if (identity) yield* recordEmail(sql, `member:${grant.id}`, identity);
  yield* sql`UPDATE shared_grants SET state='active',invite_consumed_at=COALESCE(invite_consumed_at,${token ? now : null}),
    verified_email_issuer=COALESCE(${identity?.iss ?? null},verified_email_issuer),
    verified_email_sub=COALESCE(${identity?.sub ?? null},verified_email_sub),
    verified_email=COALESCE(verified_email,${identity?.email ?? null}) WHERE grant_id=${grant.grant_id}`;
  if (key && !grant.key_id) {
    const added =
      yield* sql`INSERT OR IGNORE INTO shared_grant_keys(grant_id,member_id,key_id,source,added_at)
      VALUES(${grant.grant_id},${grant.id},${key},'enrolled',${now}) RETURNING key_id`;
    if (!added.length) return yield* new AdmissionDenied();
  }
  return { memberId: grant.id, memberName: grant.name, grantId: grant.grant_id };
});

/**
 * Whose account this is, at the service a commons's owner chose. The invited email only finds them
 * the first time: from then on they are the account, whatever its email becomes. The caller holds a
 * write transaction.
 */
export const admitAccount = Effect.fn("SharedGrants.admitAccount")(function* (
  sql: SqlClient.SqlClient,
  account: {
    readonly issuer: string;
    readonly subject: string;
    readonly email: string | undefined;
  },
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const find = (match: Statement.Fragment) => sql<{
    id: MemberId;
    name: typeof MemberName.Type;
    grant_id: string;
    membership_expires_at: string | null;
  }>`SELECT m.id,m.name,g.grant_id,g.membership_expires_at
    FROM shared_grants g JOIN shared_members m ON m.id=g.member_id
    WHERE m.removed=0 AND g.state IN ('pending','active') AND g.revoked_at IS NULL
      AND (g.membership_expires_at IS NULL OR g.membership_expires_at>${now}) AND ${match}`;
  const { issuer, subject, email } = account;
  const [known] = yield* find(
    sql`g.verified_email_issuer=${issuer} AND g.verified_email_sub=${subject}`,
  );
  const invited =
    known !== undefined || email === undefined
      ? []
      : yield* find(
          sql`g.verified_email_sub IS NULL AND g.require_key=0 AND g.invite_token_hash IS NULL
            AND g.require_email=${email}`,
        );
  const grant = known ?? (invited.length === 1 ? invited[0] : undefined);
  if (grant === undefined) return undefined;
  // The list of people shows the email they have now. `require_email` stays as invited, or the next
  // start with the same `--allow` would invite whoever has the old address by then.
  yield* sql`UPDATE shared_grants SET state='active', verified_email_issuer=${issuer},
    verified_email_sub=${subject},
    verified_email=COALESCE(${email ?? null},verified_email) WHERE grant_id=${grant.grant_id}`;
  return {
    memberId: grant.id,
    memberName: grant.name,
    grantId: grant.grant_id,
    endsAt:
      grant.membership_expires_at === null
        ? Infinity
        : DateTime.makeUnsafe(grant.membership_expires_at).epochMilliseconds,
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
