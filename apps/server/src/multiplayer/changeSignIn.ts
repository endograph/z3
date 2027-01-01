/**
 * For `t3 commons-sign-in`: moves a commons to another sign-in, or corrects the email someone signs in
 * with. `changeSignIn` does all of it in one transaction and answers what it did. The plan is the same
 * run, undone.
 */
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { type MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { normalizeEmail } from "@t3tools/shared/normalizeEmail";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CliError from "effect/cli/CliError";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { threadLinksTable } from "../guest/threadLinks.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { issuerProblem } from "./Authorizer.ts";
import { configuredEmailOrigins } from "./emailOrigins.ts";
import { type EmailCheckRow, forgetEmail, mayWork } from "./emailRule.ts";
import { replaceEmail } from "./grants.ts";
import { readOwnSignIn, readPublicOrigins, readUse } from "./isCommons.ts";
import { createTables, memberOfSession, memberSubject } from "./MultiplayerStore.ts";
import { clientSecretName, type OwnSignIn, readSignIn, recordSignIn } from "./signInRecords.ts";
import { checkSignInSettings } from "./signInService.ts";
import {
  checkService,
  isOneAddress,
  NEEDS_ONE_ADDRESS,
  readSecretFile,
  refuse,
} from "./startSignIn.ts";
import { invitedId } from "./threadInvites.ts";

export interface SignInPerson {
  readonly id: MemberId;
  readonly name: string;
  /** The name also fits someone else, so only the id tells them apart. */
  readonly isNameShared: boolean;
  /** What their first sign-in finds them by. */
  readonly email: string | undefined;
  readonly isCorrected: boolean;
  readonly lastConnected: string | undefined;
  /** The confirmed-email rule has stopped their work too. They stay out until the new service lets them in. */
  readonly isShutOut: boolean;
  /** They need a key as well, which only Z3's own sign-in asks for, and which a change of it drops. */
  readonly needsKey: boolean;
}

/** What was done, or would be. With `problems`, nothing. */
export interface SignInPlan {
  readonly from: OwnSignIn | undefined;
  /** Undefined where the sign-in stays. */
  readonly to: OwnSignIn | "z3" | undefined;
  readonly people: ReadonlyArray<SignInPerson>;
  readonly problems: ReadonlyArray<string>;
  readonly hadEmailRule: boolean;
  /** Linked computers that could still connect. */
  readonly linksKept: number;
  readonly linksEnded: number;
}

interface Change {
  readonly to?: OwnSignIn | "z3" | undefined;
  /** `Name=address`, or a member's id in place of the name. */
  readonly emails?: ReadonlyArray<string>;
}

export const labelOf = ({ id, name, isNameShared }: SignInPerson) =>
  isNameShared ? `${name} (${id})` : name;

/** Everyone who belongs here, before any of it. */
const readPeople = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, now: number) {
  const [environment] = yield* sql<{ email_issuer: string | null }>`
    SELECT email_issuer FROM shared_environment`;
  const rule = environment?.email_issuer ?? null;
  const rows = yield* sql<{
    id: MemberId;
    name: string;
    state: string | null;
    require_key: number | null;
    email: string | null;
  }>`SELECT m.id, m.name, g.state, g.require_key,
      COALESCE(g.verified_email, g.require_email, c.email) AS email
    FROM shared_members m LEFT JOIN shared_grants g ON g.member_id = m.id
    LEFT JOIN shared_email_checks c ON c.principal = 'member:' || m.id
    WHERE m.removed = 0 AND g.revoked_at IS NULL AND (g.membership_expires_at IS NULL
      OR g.membership_expires_at > ${DateTime.formatIso(DateTime.makeUnsafe(now))})
    ORDER BY m.id != ${OWNER_MEMBER_ID}, m.name, m.id`;
  const checks = new Map(
    (yield* sql<EmailCheckRow>`SELECT * FROM shared_email_checks`).map((row) => [
      row.principal,
      row,
    ]),
  );
  // Also from ended sessions. An app the owner let in is nobody's device.
  const lastConnected = new Map<MemberId, string>();
  for (const row of yield* sql<{ subject: string; member_id: MemberId | null; at: string }>`
    SELECT s.subject, l.member_id, max(COALESCE(s.last_connected_at, s.issued_at)) AS at
    FROM auth_sessions s LEFT JOIN shared_link_sessions l ON l.session_id = s.session_id
    WHERE s.session_id NOT IN (SELECT session_id FROM shared_app_sessions)
    GROUP BY s.subject, l.member_id`) {
    const id = row.member_id ?? memberOfSession(row);
    if (row.at > (lastConnected.get(id) ?? "")) lastConnected.set(id, row.at);
  }
  return {
    hasEmailRule: rule !== null,
    people: rows.map((row): SignInPerson => ({
      id: row.id,
      name: row.name,
      isNameShared: rows.some(
        ({ id, name }) => id !== row.id && (name === row.name || id === row.name),
      ),
      email: row.email ?? undefined,
      isCorrected: false,
      lastConnected: lastConnected.get(row.id),
      isShutOut:
        rule !== null &&
        row.id !== OWNER_MEMBER_ID &&
        row.state !== "pending" &&
        !mayWork(checks.get(memberSubject(row.id)), rule, now),
      needsKey: row.require_key === 1,
    })),
  };
});

/** Puts the addresses of `--email` in, and says what is wrong with them. */
const correct = (before: ReadonlyArray<SignInPerson>, emails: ReadonlyArray<string>) => {
  const problems: Array<string> = [];
  const people = new Map(before.map((person) => [person.id, person]));
  for (const entry of emails) {
    const at = entry.lastIndexOf("=");
    const who = entry.slice(0, Math.max(at, 0)).trim();
    const email = normalizeEmail(entry.slice(at + 1));
    const exact = before.filter(({ id }) => id === who);
    const found = exact.length > 0 ? exact : before.filter(({ name }) => name === who);
    const [person] = found;
    if (at < 1 || email === undefined) {
      problems.push(`--email takes "Name=name@example.com", not "${entry}".`);
    } else if (person === undefined) {
      problems.push(`Nobody here is called ${who}.`);
    } else if (found.length > 1) {
      problems.push(
        `${found.length} people fit ${who}. Use the ID instead of the name: ${found.map(labelOf).join(", ")}.`,
      );
    } else if (people.get(person.id)?.isCorrected) {
      problems.push(`${who} has two addresses in --email.`);
    } else {
      people.set(person.id, { ...person, email, isCorrected: true });
    }
  }
  return { people: [...people.values()], problems };
};

const problemsOf = (people: ReadonlyArray<SignInPerson>, isSwitch: boolean) => {
  const problems: Array<string> = [];
  if (isSwitch && people.some(({ id, email }) => id === OWNER_MEMBER_ID && email === undefined)) {
    problems.push(`The owner has no email. Add --email "${OWNER_MEMBER_ID}=me@example.com".`);
  }
  for (const [email, holders] of Map.groupBy(people, (person) => person.email)) {
    if (email === undefined || holders.length < 2) continue;
    if (!isSwitch && !holders.some(({ isCorrected }) => isCorrected)) continue;
    problems.push(
      `${holders.map(labelOf).join(" and ")} have the same email, ${email}. Correct it with --email, or remove one of them in People.`,
    );
  }
  return problems;
};

/**
 * Ends the ways in, so that none works again after a change back either. Revoked and not deleted, as
 * whose a thread is can depend on the link it came by. Outside apps stay: only the owner lets one in.
 */
const endAccess = Effect.fnUntraced(function* (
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

/** The caller holds a transaction. */
export const changeSignIn = Effect.fn("changeSignIn")(function* (
  sql: SqlClient.SqlClient,
  { to, emails = [] }: Change,
) {
  const time = yield* Clock.currentTimeMillis;
  const now = DateTime.formatIso(DateTime.makeUnsafe(time));
  // A commons that no server of this version has opened yet.
  yield* createTables(sql);
  yield* sql.unsafe(threadLinksTable);

  const from = yield* readSignIn(sql);
  const before = yield* readPeople(sql, time);
  const { people, problems } = correct(before.people, emails);
  const plan = {
    from,
    to,
    people,
    problems: [...problems, ...problemsOf(people, to !== undefined)],
    hadEmailRule: before.hasEmailRule,
    linksKept: 0,
    linksEnded: 0,
  } satisfies SignInPlan;
  const changed = people.filter((person) => to !== undefined || person.isCorrected);
  if (plan.problems.length > 0 || changed.length === 0) return plan;

  for (const person of changed) {
    yield* replaceEmail(sql, person.id, {
      email: person.email ?? null,
      // Another service decides alone who gets in. Under the same one, a key it asked for stays.
      keepsKey: to === undefined,
      isPending: to !== undefined && person.isShutOut,
    });
  }

  const corrected = new Set(people.flatMap(({ id, isCorrected }) => (isCorrected ? [id] : [])));
  if (to === undefined) {
    for (const id of corrected) {
      yield* forgetEmail(sql, memberSubject(id));
      yield* sql`DELETE FROM shared_link_codes WHERE member_id = ${id}`;
    }
    // T3 Connect lets a device in as the owner.
    if (corrected.has(OWNER_MEMBER_ID)) yield* sql`DELETE FROM auth_connect_devices`;
    return { ...plan, ...(yield* endAccess(sql, now, ({ owner }) => corrected.has(owner))) };
  }

  yield* sql`DELETE FROM shared_sign_in`;
  if (to !== "z3") yield* recordSignIn(sql, to);
  yield* sql`UPDATE shared_environment SET email_issuer = NULL, guest_links_ended_at = ${time}`;
  // With Z3's own sign-in nothing would hold a link until its person signs in, and it can let in more.
  // Elsewhere one only waits for someone who is in and can sign in. Any other would be given up.
  const canWait = new Set(
    people.flatMap(({ id, email, isCorrected, isShutOut }) =>
      email === undefined || isCorrected || isShutOut ? [] : [id],
    ),
  );
  const links = yield* endAccess(
    sql,
    now,
    ({ owner, isLink }) => !isLink || to === "z3" || !canWait.has(owner),
  );
  yield* sql`UPDATE shared_thread_links SET revoked_at = ${now} WHERE revoked_at IS NULL`;
  yield* sql`UPDATE shared_thread_invites SET revoked_at = ${now} WHERE revoked_at IS NULL`;
  yield* sql`DELETE FROM thread_watches WHERE member_id LIKE ${`${invitedId("")}%`}`;
  for (const table of [
    "shared_link_codes",
    "shared_thread_follow_codes",
    "shared_email_checks",
    "shared_sign_in_pairings",
    "shared_sign_in_sessions",
    "auth_connect_devices",
  ]) {
    yield* sql.unsafe(`DELETE FROM ${table}`);
  }
  return { ...plan, ...links };
});

/** Carries the plan out of a transaction that must leave nothing behind. */
// oxlint-disable-next-line effecttsgo/prefer-schema-tagged-error -- never leaves `attempt`
class Undone extends Data.TaggedError("Undone")<{ readonly plan: SignInPlan }> {}

const attempt = Effect.fnUntraced(function* (change: Change, isMeant: boolean) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const plan: SignInPlan = yield* changeSignIn(sql, change);
        return isMeant ? plan : yield* new Undone({ plan });
      }),
    )
    .pipe(Effect.catchTags({ Undone: ({ plan }) => Effect.succeed(plan) }));
});

export interface ChangeOptions {
  /** The address of a service, or `z3`. */
  readonly to?: string | undefined;
  readonly client?: string | undefined;
  readonly lasts?: OwnSignIn["lasts"] | undefined;
  readonly secretFile?: string | undefined;
  readonly emails?: ReadonlyArray<string>;
  readonly isConfirmed?: boolean;
}

/** What is asked for, checked as far as anyone can before someone signs in. */
const readTarget = Effect.fnUntraced(function* (
  config: ServerConfig.ServerConfig["Service"],
  { to, client, lasts, secretFile }: ChangeOptions,
) {
  const own = readOwnSignIn(config.dbPath);
  const origins = readPublicOrigins(config.dbPath);
  if (to === undefined || to === "z3") {
    if ((client ?? lasts ?? secretFile) !== undefined) {
      return yield* refuse(
        "--client, --lasts and --client-secret-file belong to a service of your own. Pass its address as --to https://id.example.com.",
      );
    }
    if (to === undefined) return {};
    if (own === undefined) return yield* refuse("People already sign in with Z3's own sign-in.");
    const attesters = yield* checkSignInSettings.pipe(
      Effect.mapError((cause) => new CliError.UserError({ cause })),
    );
    if (attesters.length === 0) {
      return yield* refuse(
        "No email service is set up here, so nobody could sign in. Use a build that has one, or set T3CODE_EMAIL_ATTESTER_URL and T3CODE_EMAIL_ATTESTER_PUBLIC_KEY. If only the server has them, set them for this command too. Nothing was changed.",
      );
    }
    if (origins.length === 0 && (yield* configuredEmailOrigins).length === 0) {
      return yield* refuse(
        "This commons has no address that people could sign in at. Start it once with --public-url https://commons.example.com. Nothing was changed.",
      );
    }
    return { to } as const;
  }
  const problem = issuerProblem(to);
  if (problem !== undefined) return yield* refuse(problem);
  const clientId = client?.trim();
  if (!clientId || lasts === undefined) {
    return yield* refuse(
      "Another service also needs --client <client ID> and --lasts 7d (or 365d, or token).",
    );
  }
  if (lasts !== "token" && Duration.toMillis(lasts) <= 0) {
    return yield* refuse("--lasts takes a length such as 7d or 365d, or token.");
  }
  if (own?.issuer === to && own.clientId === clientId) {
    return yield* refuse(
      "People already sign in there, as this client. To change how long a sign-in lasts or the client secret, start the server with --sign-in, --sign-in-client and the new value.",
    );
  }
  if (!isOneAddress(origins)) return yield* refuse(NEEDS_ONE_ADDRESS);
  const settings: OwnSignIn = { issuer: to, clientId, lasts };
  const secret =
    secretFile === undefined
      ? undefined
      : yield* readSecretFile(secretFile, "--client-secret-file");
  yield* checkService(settings, secret, `${origins[0]}/sign-in`);
  return { to: settings, secret };
});

/** Answers the plan, and carries it out if that is confirmed and nothing speaks against it. */
export const runChange = Effect.fn("changeSignIn.run")(function* (
  config: ServerConfig.ServerConfig["Service"],
  options: ChangeOptions,
) {
  if (readUse(config.dbPath) !== "commons") {
    return yield* refuse(`There is no commons in ${config.baseDir}.`);
  }
  return yield* Effect.gen(function* () {
    if (options.isConfirmed) {
      // Until the end: a server keeps what it read of these settings as long as it runs.
      yield* ServerOwnership.holdServerOwnershipLock(config.serverRuntimeStatePath).pipe(
        Effect.catchTags({
          ServerAlreadyRunningError: () =>
            Effect.fail(
              refuse(
                "The server of this commons is running, and has to be stopped for this. Everyone's work there stops with it. Stop it yourself, then run this again. Nothing was changed.",
              ),
            ),
        }),
      );
    }
    const own = readOwnSignIn(config.dbPath);
    const { to, secret } = yield* readTarget(config, options);
    const change = { to, emails: options.emails ?? [] };
    const plan = yield* attempt(change, false);
    const isAsked = to !== undefined || change.emails.length > 0;
    if (!options.isConfirmed || !isAsked || plan.problems.length > 0)
      return { plan, isDone: false };

    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    // The new secret first and the old one last, so that either service has its own at any moment.
    if (to !== undefined && to !== "z3") {
      yield* secrets.remove(clientSecretName(to));
      if (secret !== undefined) {
        yield* secrets.create(clientSecretName(to), new TextEncoder().encode(secret));
      }
    }
    // A loss of power must not undo the change after the old secret is gone.
    yield* sql`PRAGMA synchronous = FULL`;
    const done = yield* attempt(change, true);
    if (to !== undefined && own !== undefined) yield* secrets.remove(clientSecretName(own));
    return { plan: done, isDone: true };
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(SqlitePersistence.layerCliConfig, ServerSecretStore.layer).pipe(
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
  );
});
