/**
 * What a start changes in the records of email sign-ins from before one service did all of them. It
 * runs at every start, as an older server may have run in between, and finds nothing the second time.
 */
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { threadLinksTable } from "../guest/threadLinks.ts";
import { endAccess } from "./endAccess.ts";
import { keepEmail, shutOut } from "./grants.ts";
import { isClosed, readSignIn } from "./signInRecords.ts";
import type { SignInDefaults } from "./signInService.ts";
import { memberSubject } from "./subjects.ts";
import { invitedId } from "./threadInvites.ts";

interface EmailCheck {
  readonly principal: string;
  readonly email: string | null;
  readonly issuer: string | null;
  readonly token: string | null;
  readonly until: number;
  readonly refused_at: number | null;
}

/** Whom "Require a confirmed email" kept out when it ended. */
export interface EndedRule {
  /** Everyone it kept out. They sign in again. */
  readonly signedOut: ReadonlySet<MemberId>;
  /** Those of them who are out until then. What the others started goes on without them. */
  readonly shutOut: ReadonlySet<MemberId>;
}

const endEmailRule = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, now: number) {
  const iso = DateTime.formatIso(DateTime.makeUnsafe(now));
  const hasTable = yield* sql`SELECT 1 FROM sqlite_master
    WHERE type = 'table' AND name = 'shared_email_checks'`;
  const rows =
    hasTable.length === 0 ? [] : yield* sql<EmailCheck>`SELECT * FROM shared_email_checks`;
  const checks = new Map(rows.map((row) => [row.principal, row]));
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(shared_environment)`;
  const [environment] = columns.some(({ name }) => name === "email_issuer")
    ? yield* sql<{ email_issuer: string | null }>`SELECT email_issuer FROM shared_environment`
    : [];
  // Where signing in was the only way in, older servers ignored the rule too.
  const rule = environment?.email_issuer ?? null;
  const isOn = rule !== null && !isClosed(yield* readSignIn(sql));
  const isKeptOut = (principal: string) => {
    const check = checks.get(principal);
    return isOn && (check === undefined || check.refused_at !== null || check.until <= now);
  };
  /** Nobody said no: this server or the service was off for too long to ask about them again. */
  const isOnlyUnchecked = (principal: string) => {
    const check = checks.get(principal);
    return check?.refused_at === null && check.token !== null && check.issuer === rule;
  };

  const signedOut = new Set<MemberId>();
  const shutOutPeople = new Set<MemberId>();
  for (const { id, email: known } of yield* sql<{ id: MemberId; email: string | null }>`
    SELECT m.id, COALESCE(g.verified_email, g.require_email) AS email
    FROM shared_members m LEFT JOIN shared_grants g ON g.member_id = m.id
    WHERE m.removed = 0 AND g.revoked_at IS NULL`) {
    const checked = checks.get(memberSubject(id))?.email ?? null;
    const isOut = id !== OWNER_MEMBER_ID && isKeptOut(memberSubject(id));
    if (isOut) signedOut.add(id);
    if (isOut && !isOnlyUnchecked(memberSubject(id))) {
      yield* shutOut(sql, id, known ?? checked);
      shutOutPeople.add(id);
    } else if (known === null && checked !== null) {
      yield* keepEmail(sql, id, checked);
    }
  }
  for (const row of yield* sql<{ person_id: string }>`SELECT person_id FROM shared_thread_people
    WHERE verified_sub IS NOT NULL`) {
    const id = invitedId(row.person_id);
    if (!isKeptOut(id)) continue;
    // Their email lets them in again, with the invitation that names them.
    yield* sql`UPDATE shared_thread_people SET verified_issuer = NULL, verified_sub = NULL
      WHERE person_id = ${row.person_id}`;
    yield* sql`DELETE FROM shared_thread_follow_codes WHERE person_id = ${row.person_id}`;
    signedOut.add(id);
  }
  if (isOn) {
    yield* endAccess(sql, iso, ({ owner }) => signedOut.has(owner));
    for (const id of signedOut) yield* sql`DELETE FROM shared_link_codes WHERE member_id = ${id}`;
    // It had turned these off, and nobody decided to turn them on again.
    yield* sql.unsafe(threadLinksTable);
    yield* sql`UPDATE shared_thread_links SET revoked_at = ${iso} WHERE revoked_at IS NULL`;
    yield* sql`UPDATE shared_environment SET guest_links_ended_at = ${now}`;
  }
  if (rule !== null) {
    yield* sql`UPDATE shared_environment SET email_issuer = NULL`;
  }
  if (hasTable.length > 0) yield* sql`DROP TABLE shared_email_checks`;
  const ended: EndedRule | undefined = isOn ? { signedOut, shutOut: shutOutPeople } : undefined;
  return { ended, isFirst: hasTable.length > 0 };
});

/** The caller holds a transaction, and has made the tables. */
export const upgradeSignIn = Effect.fn("upgradeSignIn")(function* (
  sql: SqlClient.SqlClient,
  { attester, issuer, namedAnother }: Pick<SignInDefaults, "attester" | "issuer" | "namedAnother">,
): Effect.fn.Return<EndedRule | undefined, Effect.Error<ReturnType<typeof endEmailRule>>> {
  const { ended, isFirst } = yield* endEmailRule(sql, yield* Clock.currentTimeMillis);
  // These services have other ids for people now. Their email finds them once more. Another service
  // than Z3's may have any ids after that.
  for (const service of new Set([issuer, isFirst ? attester : undefined])) {
    if (service === undefined) continue;
    yield* sql`UPDATE shared_grants SET verified_email_issuer = NULL, verified_email_sub = NULL
      WHERE verified_email_issuer = ${service} AND verified_email_sub NOT LIKE 'email:%'`;
    yield* sql`UPDATE shared_thread_people SET verified_issuer = NULL, verified_sub = NULL
      WHERE verified_issuer = ${service} AND verified_sub NOT LIKE 'email:%'`;
  }
  // Only a commons records its service. Elsewhere the old setting may be gone by now, and the ids
  // with it.
  const isCommons = (yield* sql`SELECT 1 FROM shared_environment`).length > 0;
  if (isFirst && !isCommons) {
    yield* sql`UPDATE shared_thread_people SET verified_issuer = NULL, verified_sub = NULL
      WHERE verified_sub NOT LIKE 'email:%'`;
  }
  if (namedAnother && (yield* readSignIn(sql)) === undefined) {
    yield* sql`UPDATE shared_environment SET must_choose_sign_in = 1`;
  }
  return ended;
});
