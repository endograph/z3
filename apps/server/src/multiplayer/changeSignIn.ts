/**
 * For `t3 commons-sign-in`: changes who signs people in to a commons, whether that is the only way in,
 * or the email someone signs in with. `changeSignIn` does all of it in one transaction and answers
 * what it did. The plan is the same run, undone.
 */
import { type MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { normalizeEmail } from "@t3tools/shared/normalizeEmail";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { threadLinksTable } from "../guest/threadLinks.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { endAccess } from "./endAccess.ts";
import { replaceEmail } from "./grants.ts";
import { readPublicOrigins, readUse } from "./isCommons.ts";
import { createTables, memberOfSession } from "./MultiplayerStore.ts";
import {
  clientSecretName,
  isClosed,
  readSignIn,
  recordSignIn,
  type SignInLength,
  type SignInService,
  type SignInSetting,
} from "./signInRecords.ts";
import {
  httpsOrigins,
  readSignInState,
  serviceOf,
  type SignInDefaults,
  signInDefaults,
} from "./signInService.ts";
import { checkService, NEEDS_HTTPS, readSecretFile, readService, refuse } from "./startSignIn.ts";
import { invitedId } from "./threadInvites.ts";
import { upgradeSignIn } from "./upgradeSignIn.ts";

export interface SignInPerson {
  readonly id: MemberId;
  readonly name: string;
  /** The name also fits someone else, so only the id tells them apart. */
  readonly isNameShared: boolean;
  /** What their first sign-in finds them by. */
  readonly email: string | undefined;
  readonly isCorrected: boolean;
  readonly lastConnected: string | undefined;
  /** "Require a confirmed email" kept them out when it ended. They stay out until they sign in. */
  readonly isShutOut: boolean;
  /** They need a key as well, every time they sign in. */
  readonly needsKey: boolean;
}

/** What was done, or would be. With `problems`, nothing. */
export interface SignInPlan {
  /** Undefined where nobody signs in with an email. */
  readonly from: SignInService | undefined;
  readonly wasClosed: boolean;
  /** Undefined where the sign-in stays. */
  readonly to: SignInSetting | undefined;
  /** This build's own service, which needs no explaining. */
  readonly z3: string | undefined;
  readonly people: ReadonlyArray<SignInPerson>;
  readonly problems: ReadonlyArray<string>;
  readonly hadEmailRule: boolean;
  /** Linked computers that could still connect. */
  readonly linksKept: number;
  readonly linksEnded: number;
}

interface Change {
  readonly to?: SignInSetting | undefined;
  /** `Name=address`, or a member's id in place of the name. */
  readonly emails?: ReadonlyArray<string>;
  readonly defaults: SignInDefaults;
}

export const labelOf = ({ id, name, isNameShared }: SignInPerson) =>
  isNameShared ? `${name} (${id})` : name;

/** Everyone who belongs here, those the email rule left without a way back included. */
const readPeople = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  now: number,
  shutOut: ReadonlySet<MemberId>,
) {
  const rows = yield* sql<{
    id: MemberId;
    name: string;
    require_key: number | null;
    email: string | null;
  }>`SELECT m.id, m.name, g.require_key, COALESCE(g.verified_email, g.require_email) AS email
    FROM shared_members m LEFT JOIN shared_grants g ON g.member_id = m.id
    WHERE m.removed = 0 AND (g.membership_expires_at IS NULL
      OR g.membership_expires_at > ${DateTime.formatIso(DateTime.makeUnsafe(now))})
    ORDER BY m.id != ${OWNER_MEMBER_ID}, m.name, m.id`;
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
  return rows.map((row): SignInPerson => ({
    id: row.id,
    name: row.name,
    isNameShared: rows.some(
      ({ id, name }) => id !== row.id && (name === row.name || id === row.name),
    ),
    email: row.email ?? undefined,
    isCorrected: false,
    lastConnected: lastConnected.get(row.id),
    isShutOut: shutOut.has(row.id),
    needsKey: row.require_key === 1,
  }));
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

const problemsOf = (people: ReadonlyArray<SignInPerson>, to: SignInSetting | undefined) => {
  const problems: Array<string> = [];
  if (
    isClosed(to) &&
    people.some(({ id, email }) => id === OWNER_MEMBER_ID && email === undefined)
  ) {
    problems.push(`The owner has no email. Add --email "${OWNER_MEMBER_ID}=me@example.com".`);
  }
  for (const [email, holders] of Map.groupBy(people, (person) => person.email)) {
    if (email === undefined || holders.length < 2) continue;
    if (to === undefined && !holders.some(({ isCorrected }) => isCorrected)) continue;
    problems.push(
      `${holders.map(labelOf).join(" and ")} have the same email, ${email}. Correct it with --email, or remove one of them in People.`,
    );
  }
  return problems;
};

/** The caller holds a transaction. */
export const changeSignIn = Effect.fn("changeSignIn")(function* (
  sql: SqlClient.SqlClient,
  { to, emails = [], defaults }: Change,
) {
  const time = yield* Clock.currentTimeMillis;
  const now = DateTime.formatIso(DateTime.makeUnsafe(time));
  // A commons that no server of this version has opened yet.
  yield* createTables(sql);
  yield* sql.unsafe(threadLinksTable);
  const rule = yield* upgradeSignIn(sql, defaults);

  const setting = yield* readSignIn(sql);
  const wasClosed = isClosed(setting);
  const [environment] = yield* sql<{ must_choose_sign_in: number }>`
    SELECT must_choose_sign_in FROM shared_environment`;
  const from = serviceOf(setting, environment?.must_choose_sign_in === 1, defaults);
  const { people, problems } = correct(
    yield* readPeople(sql, time, rule?.shutOut ?? new Set()),
    emails,
  );
  const plan = {
    from,
    wasClosed,
    to,
    z3: defaults.issuer,
    people,
    problems: [...problems, ...problemsOf(people, to)],
    hadEmailRule: rule !== undefined,
    linksKept: 0,
    linksEnded: 0,
  } satisfies SignInPlan;
  const changed = people.filter((person) => to !== undefined || person.isCorrected);
  if (plan.problems.length > 0 || changed.length === 0) return plan;

  for (const person of changed) {
    yield* replaceEmail(sql, person.id, {
      email: person.email ?? null,
      keepsAccount: !person.isCorrected && (to === undefined || isSameService(from, to)),
    });
  }

  const corrected = new Set(people.flatMap(({ id, isCorrected }) => (isCorrected ? [id] : [])));
  if (to === undefined) {
    for (const id of corrected) yield* sql`DELETE FROM shared_link_codes WHERE member_id = ${id}`;
    // T3 Connect lets a device in as the owner.
    if (corrected.has(OWNER_MEMBER_ID)) yield* sql`DELETE FROM auth_connect_devices`;
    return { ...plan, ...(yield* endAccess(sql, now, ({ owner }) => corrected.has(owner))) };
  }

  yield* recordSignIn(sql, to);
  yield* sql`UPDATE shared_environment SET must_choose_sign_in = 0, guest_links_ended_at = ${time}`;
  // Beside links and keys nothing would hold a linked computer until its person signs in. Elsewhere
  // one only waits for someone who is in and can sign in. Any other would be given up.
  const canWait = new Set(
    people.flatMap(({ id, email, isCorrected, isShutOut }) =>
      email === undefined || isCorrected || isShutOut ? [] : [id],
    ),
  );
  const links = yield* endAccess(
    sql,
    now,
    ({ owner, isLink }) => !isLink || !isClosed(to) || !canWait.has(owner),
  );
  yield* sql`UPDATE shared_thread_links SET revoked_at = ${now} WHERE revoked_at IS NULL`;
  yield* sql`UPDATE shared_thread_invites SET revoked_at = ${now} WHERE revoked_at IS NULL`;
  yield* sql`DELETE FROM thread_watches WHERE member_id LIKE ${`${invitedId("")}%`}`;
  for (const table of [
    "shared_link_codes",
    "shared_thread_follow_codes",
    "shared_sign_in_pairings",
    "shared_sign_in_sessions",
    "auth_connect_devices",
  ]) {
    yield* sql.unsafe(`DELETE FROM ${table}`);
  }
  return { ...plan, ...links };
});

/** Accounts belong to both: some services name the same person differently to each client. */
const isSameService = (from: SignInService | undefined, to: SignInService) =>
  from?.issuer === to.issuer && from.clientId === to.clientId;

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
  /** The address of a service, or `z3`. Undefined for the one that is there. */
  readonly to?: string | undefined;
  readonly client?: string | undefined;
  /** Makes signing in the only way in. */
  readonly lasts?: SignInLength | undefined;
  /** Makes it one of several. */
  readonly withLinks?: boolean | undefined;
  readonly secretFile?: string | undefined;
  readonly emails?: ReadonlyArray<string>;
  readonly isConfirmed?: boolean;
}

/** What is asked for, checked as far as anyone can before someone signs in. */
const readTarget = Effect.fnUntraced(function* (
  origins: ReadonlyArray<string>,
  before: ReturnType<typeof readSignInState>,
  defaults: SignInDefaults,
  { to: address, client, lasts, withLinks = false, secretFile }: ChangeOptions,
) {
  if ((address ?? client ?? lasts ?? secretFile) === undefined && !withLinks) return {};
  if (address === undefined && (client ?? secretFile) !== undefined) {
    return yield* refuse("--client and --client-secret-file need --to https://id.example.com.");
  }
  if ((lasts !== undefined) === withLinks) {
    return yield* refuse(
      `${withLinks ? "Use only one of --lasts and --with-links." : "Say also whether signing in with an email is the only way in."} --lasts 7d (or 365d, or token) makes it that, and each device signs in again after that long. With --with-links, links and keys let people in too.`,
    );
  }
  if (lasts !== undefined && lasts !== "token" && Duration.toMillis(lasts) <= 0) {
    return yield* refuse("--lasts takes a length such as 7d or 365d, or token.");
  }
  const from = before.service;
  if (address === undefined && from === undefined) {
    return yield* refuse(
      "Nobody signs in to this commons with an email yet. Say who checks the emails, with --to z3 or --to https://id.example.com.",
    );
  }
  const service =
    address === undefined && from !== undefined && from.issuer !== defaults.issuer
      ? from
      : yield* readService(defaults, {
          address: address ?? "z3",
          client,
          hasSecret: secretFile !== undefined,
          lasts,
        });
  const to: SignInSetting = { ...service, lasts };
  const isSame = isSameService(from, to);
  if (isSame && isClosed(before.setting) === isClosed(to)) {
    return yield* refuse(
      `That is how people sign in to this commons already.${
        isClosed(to)
          ? " To change how long a sign-in lasts or the client secret, start the server with the --sign-in options and the new value."
          : " To change the client secret, start the server with the --sign-in options and the new one."
      }`,
    );
  }
  const [origin] = httpsOrigins(origins);
  if (origin === undefined) return yield* refuse(NEEDS_HTTPS);
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const secret =
    secretFile !== undefined
      ? yield* readSecretFile(secretFile, "--client-secret-file")
      : isSame
        ? Option.getOrUndefined(
            Option.map(yield* secrets.get(clientSecretName(to)), (bytes) =>
              new TextDecoder().decode(bytes),
            ),
          )
        : undefined;
  const check = checkService(to, secret, origin);
  // Links and keys let people in without it, and may be what an owner needs when it is out.
  const warning = yield* isClosed(to)
    ? check.pipe(
        Effect.mapError(({ message }) => refuse(`${message} Nothing was changed.`)),
        Effect.as(undefined),
      )
    : check.pipe(
        Effect.as(undefined),
        Effect.catch(({ message }) => Effect.succeed(message)),
      );
  return { to, secret, warning };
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
    const defaults = yield* signInDefaults;
    const before = readSignInState(config.dbPath, defaults);
    const origins = readPublicOrigins(config.dbPath);
    const { to, secret, warning } = yield* readTarget(origins, before, defaults, options);
    const change = { to, emails: options.emails ?? [], defaults };
    const plan = yield* attempt(change, false);
    const isAsked = to !== undefined || change.emails.length > 0;
    if (!options.isConfirmed || !isAsked || plan.problems.length > 0)
      return { plan, warning, isDone: false };

    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    // The new secret first and the old one last, so that either service has its own at any moment.
    if (to !== undefined) {
      yield* secret === undefined
        ? secrets.remove(clientSecretName(to))
        : secrets.set(clientSecretName(to), new TextEncoder().encode(secret));
    }
    // A loss of power must not undo the change after the old secret is gone.
    yield* sql`PRAGMA synchronous = FULL`;
    const done = yield* attempt(change, true);
    if (to !== undefined && before.service && !isSameService(before.service, to)) {
      yield* secrets.remove(clientSecretName(before.service));
    }
    return { plan: done, warning, isDone: true };
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(SqlitePersistence.layerCliConfig, ServerSecretStore.layer).pipe(
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
  );
});
