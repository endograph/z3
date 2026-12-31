/**
 * What a commons with its own sign-in remembers: who signs people in there, and which pairings and
 * sessions may be used. One that is not listed is refused. `CommonsSignIn` decides who is listed.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A file name needs a hash at once, without a service.
import * as NodeCrypto from "node:crypto";

import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { MemberId } from "@t3tools/contracts/multiplayer";
import * as Clock from "effect/Clock";
import type * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const signInTables = [
  // `lasts_ms` is NULL where a sign-in lasts as long as its ID token.
  `CREATE TABLE IF NOT EXISTS shared_sign_in (
    id INTEGER PRIMARY KEY CHECK (id = 1), issuer TEXT NOT NULL, client_id TEXT NOT NULL,
    lasts_ms INTEGER)`,
  `CREATE TABLE IF NOT EXISTS shared_sign_in_pairings (
    pairing_id TEXT PRIMARY KEY, kind TEXT NOT NULL, ends_at INTEGER NOT NULL)`,
  // `ends_at` is NULL for a host session, which ends when its own row says.
  `CREATE TABLE IF NOT EXISTS shared_sign_in_sessions (
    session_id TEXT PRIMARY KEY REFERENCES auth_sessions(session_id) ON DELETE CASCADE,
    kind TEXT NOT NULL, ends_at INTEGER)`,
];

/**
 * Where the server's secrets hold the one that a service may want from this commons. Each service
 * and client has its own, so a change that stops halfway leaves either one with the right secret.
 */
export const clientSecretName = ({ issuer, clientId }: Pick<OwnSignIn, "issuer" | "clientId">) =>
  `commons-sign-in-client-secret-${NodeCrypto.createHash("sha256")
    .update(JSON.stringify([issuer, clientId]))
    .digest("hex")
    .slice(0, 32)}`;

/** The service that signs people in to this commons. */
export interface OwnSignIn {
  readonly issuer: string;
  readonly clientId: string;
  /** How long a sign-in lasts, or as long as its ID token. */
  readonly lasts: Duration.Duration | "token";
}

/** `person` signed in at the service, `recovery` was paired with `t3 pair` on the machine. */
type PairingKind = "person" | "recovery";

/** What a pairing hands to the session it becomes. The end is fixed: no use moves it. */
export interface PairingAdmission {
  readonly kind: PairingKind;
  readonly endsAt: number;
}

const RECOVERY_LASTS = Duration.hours(24);

const lastsMs = (lasts: OwnSignIn["lasts"]) =>
  lasts === "token" ? null : Duration.toMillis(lasts);

export const recordSignIn = (sql: SqlClient.SqlClient, { issuer, clientId, lasts }: OwnSignIn) =>
  sql`INSERT INTO shared_sign_in (id, issuer, client_id, lasts_ms)
    VALUES (1, ${issuer}, ${clientId}, ${lastsMs(lasts)})`;

/** For new sign-ins only. The rest of the setting stays as the commons was started with it. */
export const changeLasts = (sql: SqlClient.SqlClient, lasts: OwnSignIn["lasts"]) =>
  sql`UPDATE shared_sign_in SET lasts_ms = ${lastsMs(lasts)}`;

export const readSignIn = (sql: SqlClient.SqlClient) =>
  Effect.map(
    sql<{ issuer: string; client_id: string; lasts_ms: number | null }>`
      SELECT issuer, client_id, lasts_ms FROM shared_sign_in`,
    ([row]): OwnSignIn | undefined =>
      row && {
        issuer: row.issuer,
        clientId: row.client_id,
        lasts: row.lasts_ms === null ? "token" : Duration.millis(row.lasts_ms),
      },
  );

export const admitPairing = Effect.fn("SignInRecords.admitPairing")(function* (
  sql: SqlClient.SqlClient,
  pairingId: string,
  { kind, endsAt }: PairingAdmission,
) {
  yield* sql`DELETE FROM shared_sign_in_pairings WHERE ends_at <= ${yield* Clock.currentTimeMillis}`;
  yield* sql`INSERT INTO shared_sign_in_pairings (pairing_id, kind, ends_at)
    VALUES (${pairingId}, ${kind}, ${endsAt})`;
});

/** For `t3 pair`, the way in on the machine itself when nobody can sign in. */
export const admitRecovery = Effect.fn("SignInRecords.admitRecovery")(function* (pairing: {
  readonly id: string;
  readonly createdAt: DateTime.Utc;
}) {
  const sql = yield* SqlClient.SqlClient;
  if ((yield* readSignIn(sql)) === undefined) return;
  yield* admitPairing(sql, pairing.id, {
    kind: "recovery",
    endsAt: pairing.createdAt.epochMilliseconds + Duration.toMillis(RECOVERY_LASTS),
  });
}, Effect.orDie);

export const pairingAdmission = (sql: SqlClient.SqlClient, pairingId: string) =>
  Effect.map(
    sql<PairingAdmission>`SELECT kind, ends_at AS "endsAt" FROM shared_sign_in_pairings
      WHERE pairing_id = ${pairingId}`,
    ([row]) => row,
  );

/** Whether a pairing code may be spent. Asked before it is, so a refused one leaves nothing. */
export const isCodeAdmitted = Effect.fn("SignInRecords.isCodeAdmitted")(function* (
  sql: SqlClient.SqlClient,
  code: string,
) {
  const rows = yield* sql`SELECT 1 FROM shared_sign_in_pairings p
    JOIN auth_pairing_links l ON l.id = p.pairing_id
    WHERE l.credential = ${code} AND p.ends_at > ${yield* Clock.currentTimeMillis}`;
  return rows.length > 0;
});

export const admitSession = (
  sql: SqlClient.SqlClient,
  sessionId: AuthSessionId,
  admission: PairingAdmission,
) =>
  sql`INSERT INTO shared_sign_in_sessions (session_id, kind, ends_at)
    VALUES (${sessionId}, ${admission.kind}, ${admission.endsAt})`;

/** For a session a `t3` command makes for itself. Does nothing where people sign in Z3's way. */
export const admitHostSession = Effect.fn("SignInRecords.admitHostSession")(function* (
  sessionId: AuthSessionId,
) {
  const sql = yield* SqlClient.SqlClient;
  if ((yield* readSignIn(sql)) === undefined) return;
  yield* sql`INSERT INTO shared_sign_in_sessions (session_id, kind) VALUES (${sessionId}, 'host')`;
}, Effect.orDie);

export const isSessionAdmitted = (sql: SqlClient.SqlClient, sessionId: string) =>
  Effect.map(
    sql`SELECT 1 FROM shared_sign_in_sessions WHERE session_id = ${sessionId}`,
    (rows) => rows.length > 0,
  );

/** The fixed end of a session, which renewing it must not move. Undefined for any other session. */
export const sessionEnd = (sql: SqlClient.SqlClient, sessionId: string) =>
  Effect.map(
    sql<{ ends_at: number | null }>`
      SELECT ends_at FROM shared_sign_in_sessions WHERE session_id = ${sessionId}`,
    ([row]) => row?.ends_at ?? undefined,
  );

/** When this person's last sign-in ends, on whichever device. 0 without one. */
export const lastSignInEnd = (sql: SqlClient.SqlClient, memberId: MemberId) =>
  Effect.map(
    sql<{ until: number | null }>`SELECT max(a.ends_at) AS until FROM shared_sign_in_sessions a
      JOIN auth_sessions s ON s.session_id = a.session_id
      WHERE a.kind = 'person' AND s.subject = ${`member:${memberId}`} AND s.revoked_at IS NULL`,
    ([row]) => row?.until ?? 0,
  );
