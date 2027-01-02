// oxlint-disable effecttsgo/node-builtin-import -- hashes of link codes.
import * as NodeCrypto from "node:crypto";

import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MemberId,
  MemberLinkAccess,
  type MemberThread,
  type ModelUpgradeAnswer,
  MultiplayerError,
  type ThreadWatch,
  type ThreadWatchAction,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import { spokeAt } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerConfig from "../config.ts";
import { commentsTable } from "./appComments.ts";
import { CurrentPerson, type Person, runAs } from "./CurrentPerson.ts";
import { grantTables, revokeGrants } from "./grants.ts";
import {
  isClosed,
  lastSignInEnd,
  readSignIn,
  recordSignIn,
  type SignInSetting,
  signInTables,
} from "./signInRecords.ts";
import { signInDefaults } from "./signInService.ts";
import { alreadyUsed, NEEDS_PUBLIC_URL } from "./publicUrl.ts";
import { memberOfSession, memberSubject, NOBODY } from "./subjects.ts";
import { inviteTables, invitedThreads, isInvitedId } from "./threadInvites.ts";
import { upgradeSignIn } from "./upgradeSignIn.ts";

export { memberOfSession, memberSubject, NOBODY };

/** An outside app that the owner let in: what it is called here, and whether it may comment. */
export interface AppBinding {
  readonly name: string;
  readonly canComment: boolean;
}

export interface StoredMember {
  readonly id: MemberId;
  readonly name: string;
  readonly removed: boolean;
}

/** Which person, from which of their environments, a link belongs to. */
export interface LinkBinding {
  readonly memberId: MemberId;
  /** Tells a person's links apart. The linking side names it, so it proves nothing. */
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly access: MemberLinkAccess;
  readonly enrollDevices?: boolean;
  readonly keyId?: string;
}

const isLinkAccess = Schema.is(MemberLinkAccess);
const toBinding = (row: {
  readonly member_id: string;
  readonly environment_id: string;
  readonly label: string;
  readonly access: string;
  readonly enroll_devices?: number;
  readonly key_id?: string | null;
}): LinkBinding => ({
  ...(row.enroll_devices === 1 ? { enrollDevices: true } : {}),
  ...(row.key_id ? { keyId: row.key_id } : {}),
  memberId: MemberId.make(row.member_id),
  environmentId: EnvironmentId.make(row.environment_id),
  label: row.label,
  access: isLinkAccess(row.access) ? row.access : "read-only",
});

export type StoreChange =
  | { readonly type: "people" }
  /** Who can open a single thread, or which threads someone invited can open. */
  | { readonly type: "access" }
  | { readonly type: "watch"; readonly memberId: MemberId; readonly threadId: ThreadId }
  | { readonly type: "modelUpgrade"; readonly memberId: MemberId }
  | { readonly type: "thread"; readonly thread: MemberThread };

/** Typed codes are read without case, spaces or dashes, so they are hashed that way too. */
export const hashLinkCode = (code: string) =>
  NodeCrypto.createHash("sha256")
    .update(code.toUpperCase().replace(/[^0-9A-Z]/g, ""))
    .digest("hex");

// Own tables, outside the numbered migrations, so upstream can add migrations without a clash.
// The first builds with sharing left `multiplayer_*` tables of another layout behind. Do not reuse
// those names.
export const createTables = Effect.fn("MultiplayerStore.createTables")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* Effect.forEach(
    [
      ...grantTables,
      ...inviteTables,
      ...signInTables,
      `CREATE TABLE IF NOT EXISTS thread_watches (
        member_id TEXT NOT NULL, thread_id TEXT NOT NULL, seen INTEGER NOT NULL,
        PRIMARY KEY (member_id, thread_id))`,
      `CREATE TABLE IF NOT EXISTS model_upgrade_answers (
        member_id TEXT NOT NULL, model TEXT NOT NULL, accepted INTEGER NOT NULL,
        PRIMARY KEY (member_id, model))`,
      `CREATE TABLE IF NOT EXISTS shared_environment (
        id INTEGER PRIMARY KEY CHECK (id = 1), instructions TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT '', public_url TEXT, guest_links_ended_at INTEGER,
        must_choose_sign_in INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS shared_members (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS shared_threads (thread_id TEXT PRIMARY KEY, member_id TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS shared_tasks (task_id TEXT PRIMARY KEY, member_id TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS shared_link_codes (
        code_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, environment_id TEXT NOT NULL,
        label TEXT NOT NULL, access TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS shared_link_sessions (
        session_id TEXT PRIMARY KEY, member_id TEXT NOT NULL, environment_id TEXT NOT NULL,
        label TEXT NOT NULL, access TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS shared_app_sessions (session_id TEXT PRIMARY KEY, name TEXT NOT NULL)`,
      commentsTable,
    ],
    (statement) => sql.unsafe(statement),
    { discard: true },
  );
  for (const table of ["shared_link_codes", "shared_link_sessions"]) {
    const fields = yield* sql.unsafe<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!fields.some((field) => field.name === "enroll_devices"))
      yield* sql.unsafe(
        `ALTER TABLE ${table} ADD COLUMN enroll_devices INTEGER NOT NULL DEFAULT 0`,
      );
    if (!fields.some((field) => field.name === "key_id"))
      yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN key_id TEXT`);
  }
  // An app let in before comments existed was approved to read, so it stays at that.
  const appFields = yield* sql<{ name: string }>`PRAGMA table_info(shared_app_sessions)`;
  if (!appFields.some(({ name }) => name === "can_comment")) {
    yield* sql`ALTER TABLE shared_app_sessions ADD COLUMN can_comment INTEGER NOT NULL DEFAULT 0`;
  }
  // A commons started by an earlier build has the table without it.
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(shared_environment)`;
  if (!columns.some(({ name }) => name === "purpose")) {
    yield* sql`ALTER TABLE shared_environment ADD COLUMN purpose TEXT NOT NULL DEFAULT ''`;
  }
  // NULL until its owner names the addresses. Empty says that it has none.
  if (!columns.some(({ name }) => name === "public_url")) {
    yield* sql`ALTER TABLE shared_environment ADD COLUMN public_url TEXT`;
  }
  if (!columns.some(({ name }) => name === "guest_links_ended_at")) {
    yield* sql`ALTER TABLE shared_environment ADD COLUMN guest_links_ended_at INTEGER`;
  }
  if (!columns.some(({ name }) => name === "must_choose_sign_in")) {
    yield* sql`ALTER TABLE shared_environment
      ADD COLUMN must_choose_sign_in INTEGER NOT NULL DEFAULT 0`;
  }
  const signInFields = yield* sql<{ name: string }>`PRAGMA table_info(shared_sign_in)`;
  if (!signInFields.some(({ name }) => name === "with_links")) {
    yield* sql`ALTER TABLE shared_sign_in ADD COLUMN with_links INTEGER NOT NULL DEFAULT 0`;
  }
});

/** Makes this environment a commons, for good. `startShared` decides whether it may be. */
export const recordShared = Effect.fn("MultiplayerStore.recordShared")(function* (
  sql: SqlClient.SqlClient,
  publicOrigins?: ReadonlyArray<string>,
  signIn?: SignInSetting,
) {
  yield* createTables(sql);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`INSERT INTO shared_environment (id, public_url)
        VALUES (1, ${publicOrigins?.join(",") ?? null})`;
      yield* sql`INSERT INTO shared_members (id, name) VALUES (${OWNER_MEMBER_ID}, 'Owner')`;
      if (signIn !== undefined) yield* recordSignIn(sql, signIn);
    }),
  );
});

/** Shares an environment nobody has worked in yet, or answers why it cannot be shared. */
export const startShared = Effect.fn("MultiplayerStore.startShared")(function* (
  sql: SqlClient.SqlClient,
  baseDir: string,
  publicOrigins: ReadonlyArray<string> | undefined,
  signIn?: SignInSetting,
) {
  yield* createTables(sql);
  if ((yield* sql`SELECT 1 FROM shared_environment`).length > 0) return null;
  const threads = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads LIMIT 1`;
  if (threads.length > 0) {
    return alreadyUsed(baseDir);
  }
  if (publicOrigins === undefined) return NEEDS_PUBLIC_URL;
  yield* recordShared(sql, publicOrigins, signIn);
  return null;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const changes = yield* PubSub.unbounded<StoreChange>();

  yield* createTables(sql);
  // Before anything else reads who may be here: this is built before the server listens or runs a
  // schedule.
  const rule = yield* sql.withTransaction(upgradeSignIn(sql, yield* signInDefaults));
  if (rule !== undefined) {
    yield* Effect.logWarning(
      `"Require a confirmed email" has ended. Signed out because it kept them out: ${rule.signedOut.size}. Each can come back with the email known for them. Invite anyone without one again. Links, keys and added devices let people in without an email now, so look through People for anyone who has left. Or have each device sign in again after some time, with t3 commons-sign-in --lasts.`,
    );
  }
  const signIn = yield* readSignIn(sql);

  const [environment] = yield* sql<{
    instructions: string;
    purpose: string;
    public_url: string | null;
    guest_links_ended_at: number | null;
    must_choose_sign_in: number;
  }>`SELECT instructions, purpose, public_url, guest_links_ended_at, must_choose_sign_in FROM shared_environment`;
  const isShared = environment !== undefined;
  let instructions = environment?.instructions ?? "";
  let purpose = environment?.purpose ?? "";
  // Tests build this without a server.
  const given = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerConfig.ServerConfig),
  )?.publicUrl;
  let publicOrigins: ReadonlyArray<string> | undefined = environment?.public_url
    ?.split(",")
    .filter((origin) => origin !== "");
  if (isShared && given !== undefined) {
    if (publicOrigins === undefined || given.replacesRecorded) {
      publicOrigins = given.origins;
      yield* sql`UPDATE shared_environment SET public_url = ${given.origins.join(",")}`;
    } else if (publicOrigins.join(",") !== given.origins.join(",")) {
      const named = (origins: ReadonlyArray<string>) => origins.join(",") || "none";
      yield* Effect.logWarning(
        `This commons keeps its recorded address, ${named(publicOrigins)}, and ignores T3CODE_PUBLIC_URL, ${named(given.origins)}. To change it, start it once with --public-url.`,
      );
    }
  }

  const members = new Map<MemberId, StoredMember>();
  for (const row of yield* sql<{
    id: string;
    name: string;
    removed: number;
  }>`SELECT id, name, removed FROM shared_members`) {
    const id = MemberId.make(row.id);
    members.set(id, { id, name: row.name, removed: row.removed !== 0 });
  }

  const threads = new Map<ThreadId, MemberThread>();
  for (const row of yield* sql<{ thread_id: string; member_id: string }>`
    SELECT thread_id, member_id FROM shared_threads`) {
    const threadId = ThreadId.make(row.thread_id);
    threads.set(threadId, { threadId, memberId: MemberId.make(row.member_id) });
  }

  const taskOwners = new Map<string, MemberId>();
  for (const row of yield* sql<{ task_id: string; member_id: string }>`
    SELECT task_id, member_id FROM shared_tasks`) {
    taskOwners.set(row.task_id, MemberId.make(row.member_id));
  }

  const linkSessions = new Map<string, LinkBinding>();
  for (const row of yield* sql<{
    session_id: string;
    member_id: string;
    environment_id: string;
    label: string;
    access: string;
  }>`SELECT * FROM shared_link_sessions`) {
    linkSessions.set(row.session_id, toBinding(row));
  }

  const appSessions = new Map<string, AppBinding>();
  for (const row of yield* sql<{ session_id: string; name: string; can_comment: number }>`
    SELECT session_id, name, can_comment FROM shared_app_sessions`) {
    appSessions.set(row.session_id, { name: row.name, canComment: row.can_comment !== 0 });
  }

  const publish = (change: StoreChange) => Effect.asVoid(PubSub.publish(changes, change));
  const peopleChanged = publish({ type: "people" });

  const personOf = (id: MemberId): Person | undefined =>
    isShared ? { id, name: members.get(id)?.name ?? "nobody here" } : undefined;
  const claimThread = Effect.fn("MultiplayerStore.claimThread")(function* (thread: MemberThread) {
    if (!isShared || threads.has(thread.threadId) || thread.memberId === NOBODY) return;
    threads.set(thread.threadId, thread);
    yield* sql`
      INSERT INTO shared_threads (thread_id, member_id)
      VALUES (${thread.threadId}, ${thread.memberId})
      ON CONFLICT(thread_id) DO NOTHING`;
    yield* publish({ type: "thread", thread });
  }, Effect.orDie);

  /**
   * Whose thread this is. One started by another thread, such as a delegated task, belongs to
   * whoever that thread belongs to, and one a linked environment started to whoever linked it.
   */
  const memberThread = Effect.fn("MultiplayerStore.memberThread")(function* (threadId: ThreadId) {
    const lineage: ThreadId[] = [];
    let current = threadId;
    let memberId: MemberId | undefined;
    while (memberId === undefined) {
      const known = threads.get(current);
      if (known !== undefined) {
        if (current === threadId) return known;
        memberId = known.memberId;
        break;
      }
      if (!isShared || lineage.length > 32) break;
      const thread = yield* projections
        .findThread(current)
        .pipe(Effect.orElseSucceed(() => undefined));
      const found = thread != null && "id" in thread ? thread : undefined;
      if (found === undefined) break;
      const parent = found.lineage.parentThreadId ?? found.launchedFrom?.threadId ?? null;
      if (parent !== null && parent !== current) {
        lineage.push(current);
        current = ThreadId.make(parent);
        continue;
      }
      memberId =
        found.linkOrigin === undefined
          ? undefined
          : linkSessions.get(found.linkOrigin.sessionId)?.memberId;
      break;
    }
    const thread: MemberThread = {
      threadId,
      memberId: memberId ?? (!isShared ? OWNER_MEMBER_ID : NOBODY),
    };
    // Inherited ownership is kept, so deleting the parent cannot orphan the child.
    if (memberId !== undefined && memberId !== NOBODY && lineage.length > 0) {
      yield* claimThread(thread);
    }
    return thread;
  });

  const saveMember = Effect.fn("MultiplayerStore.saveMember")(function* (member: StoredMember) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
      INSERT INTO shared_members (id, name, removed)
      VALUES (${member.id}, ${member.name}, ${member.removed ? 1 : 0})
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, removed = excluded.removed`;
        if (member.removed) yield* revokeGrants(sql, member.id);
      }),
    );
    members.set(member.id, member);
    yield* peopleChanged;
  }, Effect.orDie);

  const isActive = Effect.fn("MultiplayerStore.isActive")(function* (memberId: MemberId) {
    if (members.get(memberId)?.removed !== false) return false;
    const now = yield* DateTime.now;
    const blocked = yield* sql`SELECT 1 FROM shared_grants WHERE member_id=${memberId} AND
      (revoked_at IS NOT NULL OR state!='active' OR membership_expires_at<=${DateTime.formatIso(now)})`;
    return blocked.length === 0;
  }, Effect.orDie);

  const hasCurrentSignIn = Effect.fn("MultiplayerStore.hasCurrentSignIn")(function* (
    memberId: MemberId,
  ) {
    if (!isClosed(signIn)) return true;
    return (yield* lastSignInEnd(sql, memberId)) > (yield* Clock.currentTimeMillis);
  }, Effect.orDie);

  const isLinkKept = Effect.fn("MultiplayerStore.isLinkKept")(function* (binding: LinkBinding) {
    if (!(yield* isActive(binding.memberId))) return false;
    if (!binding.keyId) return true;
    const rows =
      yield* sql`SELECT 1 FROM shared_grant_keys WHERE member_id=${binding.memberId} AND key_id=${binding.keyId} AND revoked_at IS NULL`;
    return rows.length > 0;
  }, Effect.orDie);

  const canWatch = Effect.fn("MultiplayerStore.canWatch")(function* (
    id: MemberId,
    threadId: ThreadId,
  ) {
    if (isInvitedId(id)) return (yield* invitedThreads(sql, id)).includes(threadId);
    return isShared ? yield* isActive(id) : id === OWNER_MEMBER_ID;
  }, Effect.orDie);

  const watches = Effect.fn("MultiplayerStore.watches")(function* (
    memberId: MemberId,
    threadId?: ThreadId,
  ) {
    const rows = yield* sql<ThreadWatch>`
      SELECT w.thread_id AS threadId, w.seen FROM thread_watches w
      JOIN orchestration_v2_projection_threads t ON t.thread_id = w.thread_id
      WHERE w.member_id = ${memberId} AND t.deleted_at IS NULL
      ${threadId === undefined ? sql`` : sql`AND w.thread_id = ${threadId}`}`.pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not load watched threads.", { cause })),
      Effect.mapError(() => new MultiplayerError({ detail: "Could not load watched threads." })),
    );
    return yield* Effect.filter(rows, (row) => canWatch(memberId, row.threadId));
  });

  const changeWatch = Effect.fn("MultiplayerStore.changeWatch")(
    function* (memberId: MemberId, { action, threadId, through }: ThreadWatchAction) {
      if (!(yield* canWatch(memberId, threadId))) {
        return yield* new MultiplayerError({
          detail: "You no longer have access to this environment.",
        });
      }
      if (action === "unwatch") {
        yield* sql`DELETE FROM thread_watches WHERE member_id = ${memberId} AND thread_id = ${threadId}`;
      } else {
        const shell = yield* projections.getThreadShell(threadId);
        if (!shell || shell.archivedAt || shell.deletedAt) {
          return yield* new MultiplayerError({ detail: "That thread is unavailable." });
        }
        const seen = Math.min(through, spokeAt(shell)?.epochMilliseconds ?? 0);
        // A late read from a second device must never recreate an unwatched thread.
        if (action === "watch") {
          yield* sql`INSERT OR IGNORE INTO thread_watches (member_id, thread_id, seen)
          VALUES (${memberId}, ${threadId}, ${seen})`;
        } else {
          yield* sql`UPDATE thread_watches SET seen = ${seen}
          WHERE member_id = ${memberId} AND thread_id = ${threadId} AND seen < ${seen}`;
        }
      }
      yield* publish({ type: "watch", memberId, threadId });
    },
    Effect.mapError((error) =>
      error._tag === "MultiplayerError"
        ? error
        : new MultiplayerError({ detail: "Could not update watched threads." }),
    ),
  );

  const modelUpgrades = Effect.fn("MultiplayerStore.modelUpgrades")(function* (memberId: MemberId) {
    const rows = yield* sql<{ model: string; accepted: number }>`
      SELECT model, accepted FROM model_upgrade_answers WHERE member_id = ${memberId}`.pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not load model answers.", { cause })),
      Effect.mapError(() => new MultiplayerError({ detail: "Could not load model answers." })),
    );
    return rows.map(({ model, accepted }) => ({ model, accepted: accepted === 1 }));
  });

  const answerModelUpgrade = Effect.fn("MultiplayerStore.answerModelUpgrade")(function* (
    memberId: MemberId,
    { model, accepted }: ModelUpgradeAnswer,
  ) {
    yield* sql`INSERT INTO model_upgrade_answers (member_id, model, accepted)
      VALUES (${memberId}, ${model}, ${accepted ? 1 : 0})
      ON CONFLICT (member_id, model) DO UPDATE SET accepted = MAX(accepted, excluded.accepted)`.pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not save a model answer.", { cause })),
      Effect.mapError(() => new MultiplayerError({ detail: "Could not save a model answer." })),
    );
    yield* publish({ type: "modelUpgrade", memberId });
  });

  return MultiplayerStore.of({
    isShared: () => isShared,
    instructions: () => instructions,
    setInstructions: Effect.fn("MultiplayerStore.setInstructions")(function* (text) {
      instructions = text;
      yield* sql`UPDATE shared_environment SET instructions = ${text}`;
      yield* peopleChanged;
    }, Effect.orDie),
    publicOrigins: () => publicOrigins,
    signIn: () => signIn,
    isClosed: () => isClosed(signIn),
    mustChooseSignIn: () => environment?.must_choose_sign_in === 1,
    guestLinksEndedAt: () => environment?.guest_links_ended_at ?? undefined,
    purpose: () => purpose,
    setPurpose: Effect.fn("MultiplayerStore.setPurpose")(function* (text) {
      purpose = text;
      yield* sql`UPDATE shared_environment SET purpose = ${text}`;
      yield* peopleChanged;
    }, Effect.orDie),
    changes,
    peopleChanged,
    accessChanged: publish({ type: "access" }),
    members: () => [...members.values()],
    member: (id) => members.get(id),
    personOf,
    personOfThread: Effect.fn("MultiplayerStore.personOfThread")(function* (threadId) {
      return isShared ? personOf((yield* memberThread(threadId)).memberId) : undefined;
    }),
    saveMember,
    allThreads: () => [...threads.values()],
    isClaimed: (threadId) => threads.has(threadId),
    memberThread,
    claimThread,
    threadsOf: (memberId) => [...threads.values()].filter((entry) => entry.memberId === memberId),
    taskOwner: (taskId) => taskOwners.get(taskId),
    claimTask: Effect.fn("MultiplayerStore.claimTask")(function* (taskId, memberId) {
      if (!isShared || taskOwners.has(taskId)) return;
      yield* sql`INSERT INTO shared_tasks (task_id, member_id) VALUES (${taskId}, ${memberId})
        ON CONFLICT(task_id) DO NOTHING`;
      taskOwners.set(taskId, memberId);
    }, Effect.orDie),
    bindLinkCode: Effect.fn("MultiplayerStore.bindLinkCode")(function* (codeHash, binding, ttl) {
      const now = yield* Clock.currentTimeMillis;
      yield* sql`DELETE FROM shared_link_codes WHERE expires_at <= ${now}`;
      yield* sql`
        INSERT INTO shared_link_codes
          (code_hash, member_id, environment_id, label, access, enroll_devices, key_id, expires_at)
        VALUES (${codeHash}, ${binding.memberId}, ${binding.environmentId}, ${binding.label},
          ${binding.access}, ${binding.enrollDevices ? 1 : 0}, ${binding.keyId ?? null}, ${now + Duration.toMillis(ttl)})`;
    }, Effect.orDie),
    takeLinkCode: Effect.fn("MultiplayerStore.takeLinkCode")(function* (codeHash) {
      const now = yield* Clock.currentTimeMillis;
      const [row] = yield* sql<{
        member_id: string;
        environment_id: string;
        label: string;
        access: string;
        expires_at: number;
      }>`DELETE FROM shared_link_codes WHERE code_hash = ${codeHash} RETURNING *`;
      if (row === undefined || row.expires_at <= now) return undefined;
      const binding = toBinding(row);
      return members.get(binding.memberId)?.removed === false ? binding : undefined;
    }, Effect.orDie),
    dropLinkCodes: Effect.fn("MultiplayerStore.dropLinkCodes")(function* (memberId) {
      yield* sql`DELETE FROM shared_link_codes WHERE member_id = ${memberId}`;
    }, Effect.orDie),
    bindLinkSession: Effect.fn("MultiplayerStore.bindLinkSession")(function* (sessionId, binding) {
      yield* sql`
        INSERT INTO shared_link_sessions (session_id, member_id, environment_id, label, access, enroll_devices, key_id)
        VALUES (${sessionId}, ${binding.memberId}, ${binding.environmentId}, ${binding.label},
          ${binding.access}, ${binding.enrollDevices ? 1 : 0}, ${binding.keyId ?? null})`;
      linkSessions.set(sessionId, binding);
      yield* peopleChanged;
    }, Effect.orDie),
    isLinkActive: Effect.fn("MultiplayerStore.isLinkActive")(function* (binding: LinkBinding) {
      return (yield* isLinkKept(binding)) && (yield* hasCurrentSignIn(binding.memberId));
    }),
    isLinkPaused: Effect.fn("MultiplayerStore.isLinkPaused")(function* (binding: LinkBinding) {
      return (yield* isLinkKept(binding)) && !(yield* hasCurrentSignIn(binding.memberId));
    }),
    hasCurrentSignIn,
    linkSession: (sessionId) => linkSessions.get(sessionId),
    bindAppSession: Effect.fn("MultiplayerStore.bindAppSession")(function* (sessionId, app) {
      yield* sql`INSERT INTO shared_app_sessions (session_id, name, can_comment)
        VALUES (${sessionId}, ${app.name}, ${app.canComment ? 1 : 0})`;
      appSessions.set(sessionId, app);
      yield* peopleChanged;
    }, Effect.orDie),
    appSession: (sessionId) => appSessions.get(sessionId),
    isActive,
    watches,
    changeWatch,
    modelUpgrades,
    answerModelUpgrade,
    compactions: Effect.fn("MultiplayerStore.compactions")(function* (threadId) {
      const [row] = yield* sql<{ count: number }>`
        SELECT COUNT(*) AS count FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND type = 'compaction'`;
      return row?.count ?? 0;
    }, Effect.orDie),
  });
});

/** Who shares this environment, and whose thread is whose. Knows no sessions or processes. */
export class MultiplayerStore extends Context.Service<
  MultiplayerStore,
  {
    /** False in a personal environment, where everything here answers "the owner". */
    readonly isShared: () => boolean;
    readonly instructions: () => string;
    readonly setInstructions: (text: string) => Effect.Effect<void>;
    /** The addresses people open a commons at. Undefined until its owner has named them. */
    readonly publicOrigins: () => ReadonlyArray<string> | undefined;
    /** How its owner set signing in with an email. Undefined for Z3's service beside links and keys. */
    readonly signIn: () => SignInSetting | undefined;
    /** Whether signing in at that service is the only way in. Never in a personal environment. */
    readonly isClosed: () => boolean;
    /** Whether email sign-in waits for its owner to choose a service with `t3 commons-sign-in`. */
    readonly mustChooseSignIn: () => boolean;
    /** When the commons last changed its sign-in. Guest links from before then let nobody in. */
    readonly guestLinksEndedAt: () => number | undefined;
    /** What the commons is for. No agent session gets it; empty when the owner wrote none. */
    readonly purpose: () => string;
    readonly setPurpose: (text: string) => Effect.Effect<void>;
    readonly watches: (
      memberId: MemberId,
      threadId?: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadWatch>, MultiplayerError>;
    readonly changeWatch: (
      memberId: MemberId,
      action: ThreadWatchAction,
    ) => Effect.Effect<void, MultiplayerError>;
    readonly modelUpgrades: (
      memberId: MemberId,
    ) => Effect.Effect<ReadonlyArray<ModelUpgradeAnswer>, MultiplayerError>;
    readonly answerModelUpgrade: (
      memberId: MemberId,
      answer: ModelUpgradeAnswer,
    ) => Effect.Effect<void, MultiplayerError>;
    readonly changes: PubSub.PubSub<StoreChange>;
    readonly peopleChanged: Effect.Effect<void>;
    readonly accessChanged: Effect.Effect<void>;
    readonly members: () => ReadonlyArray<StoredMember>;
    readonly member: (id: MemberId) => StoredMember | undefined;
    /** Undefined in a personal environment. */
    readonly personOf: (id: MemberId) => Person | undefined;
    readonly personOfThread: (threadId: ThreadId) => Effect.Effect<Person | undefined>;
    readonly saveMember: (member: StoredMember) => Effect.Effect<void>;
    readonly allThreads: () => ReadonlyArray<MemberThread>;
    readonly isClaimed: (threadId: ThreadId) => boolean;
    readonly memberThread: (threadId: ThreadId) => Effect.Effect<MemberThread>;
    readonly claimThread: (thread: MemberThread) => Effect.Effect<void>;
    readonly threadsOf: (memberId: MemberId) => ReadonlyArray<MemberThread>;
    readonly taskOwner: (taskId: string) => MemberId | undefined;
    readonly claimTask: (taskId: string, memberId: MemberId) => Effect.Effect<void>;
    readonly bindLinkCode: (
      codeHash: string,
      binding: LinkBinding,
      ttl: Duration.Duration,
    ) => Effect.Effect<void>;
    /** Uses the code up. Undefined for one nobody issued, an expired one, and a removed person's. */
    readonly takeLinkCode: (codeHash: string) => Effect.Effect<LinkBinding | undefined>;
    readonly dropLinkCodes: (memberId: MemberId) => Effect.Effect<void>;
    readonly bindLinkSession: (sessionId: string, binding: LinkBinding) => Effect.Effect<void>;
    /** Where signing in is the only way in, only while its person has a sign-in. */
    readonly isLinkActive: (binding: LinkBinding) => Effect.Effect<boolean>;
    /** Whether a new sign-in of its person is all that this link is missing. */
    readonly isLinkPaused: (binding: LinkBinding) => Effect.Effect<boolean>;
    /** Always true where links and keys work too, as sign-ins have no fixed end there. */
    readonly hasCurrentSignIn: (memberId: MemberId) => Effect.Effect<boolean>;
    /** Kept once the session ends, so its threads stay their person's. */
    readonly linkSession: (sessionId: string) => LinkBinding | undefined;
    /** Marks a session as an outside app the owner let in as itself. */
    readonly bindAppSession: (sessionId: string, app: AppBinding) => Effect.Effect<void>;
    /** Undefined for every session but an app's. */
    readonly appSession: (sessionId: string) => AppBinding | undefined;
    readonly isActive: (memberId: MemberId) => Effect.Effect<boolean>;
    /** How often a thread's agent has replaced its context with a summary. */
    readonly compactions: (threadId: ThreadId) => Effect.Effect<number>;
  }
>()("t3/multiplayer/MultiplayerStore") {}

export const layer = Layer.effect(MultiplayerStore, make.pipe(Effect.orDie));

/**
 * The session a provider that serves many threads from one process uses for this thread. In a
 * commons each person gets their own, since the process carries one person's name.
 */
export const sharedSessionId = Effect.map(
  Effect.serviceOption(MultiplayerStore),
  (store) => (threadId: ThreadId, sessionId: ProviderSessionId) =>
    Option.isNone(store) || !store.value.isShared()
      ? Effect.succeed(sessionId)
      : Effect.map(store.value.memberThread(threadId), ({ memberId }) =>
          ProviderSessionId.make(`${sessionId}:${memberId}`),
        ),
);

/** Runs what a session asked for as the person it was paired to. */
export const runAsMember =
  (memberId: MemberId) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.flatMap(Effect.serviceOption(MultiplayerStore), (store) =>
      Option.isNone(store) ? effect : runAs(store.value.personOf(memberId))(effect),
    );

/** The same for an agent signed in from outside, whose session a person's link created. */
export const runAsMcpClient =
  (sessionId: string | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.flatMap(Effect.serviceOption(MultiplayerStore), (store) => {
      if (Option.isNone(store)) return effect;
      const link = sessionId === undefined ? undefined : store.value.linkSession(sessionId);
      return runAs(store.value.personOf(link?.memberId ?? NOBODY))(effect);
    });

/** For layers that also run without sharing. */
export const sharedNow = Effect.map(
  Effect.serviceOption(MultiplayerStore),
  (store) => () => Option.isSome(store) && store.value.isShared(),
);

/** Who a thread belongs to, by name; null in a personal environment. */
export const personOfThread = Effect.map(
  Effect.serviceOption(MultiplayerStore),
  (store) => (threadId: ThreadId) =>
    Option.isNone(store)
      ? Effect.succeed(null)
      : Effect.map(store.value.personOfThread(threadId), (person) => person?.name ?? null),
);

/** Whether a session may act inside a thread; undefined where every session is the owner's. */
export const ownsThread = (memberId: MemberId) =>
  Effect.map(Effect.serviceOption(MultiplayerStore), (store) =>
    Option.isNone(store)
      ? undefined
      : (threadId: string) =>
          isInvitedId(memberId)
            ? Effect.succeed(false)
            : store.value.isShared()
              ? Effect.flatMap(store.value.memberThread(ThreadId.make(threadId)), (thread) =>
                  thread.memberId === memberId
                    ? store.value.isActive(memberId)
                    : Effect.succeed(false),
                )
              : Effect.succeed(true),
  );

/** Of a list of threads, those a session may manage: all for the owner, their own for anyone else. */
export const managedBy =
  (memberId: MemberId) =>
  <T extends { readonly threadId: ThreadId }>(rows: ReadonlyArray<T>) =>
    Effect.flatMap(ownsThread(memberId), (owns) =>
      owns === undefined || memberId === OWNER_MEMBER_ID
        ? Effect.succeed(rows)
        : Effect.filter(rows, (row) => owns(row.threadId)),
    );

/** Runs what a thread's agent asked for as the person the thread belongs to. */
export const runAsThreadOwner =
  (threadId: ThreadId) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.flatMap(Effect.serviceOption(MultiplayerStore), (store) =>
      Option.isNone(store)
        ? effect
        : Effect.flatMap(store.value.personOfThread(threadId), (person) => runAs(person)(effect)),
    );

/** For what anyone here can change and nobody answers for: it reaches no one's threads or accounts. */
export const asNobody = Effect.map(
  Effect.serviceOption(MultiplayerStore),
  (store) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Option.isNone(store) ? effect : runAs(store.value.personOf(NOBODY))(effect),
);

/** Scheduled tasks run as whoever saved them first. */
export const taskOwners = Effect.map(Effect.serviceOption(MultiplayerStore), (store) => ({
  access: Effect.gen(function* () {
    const person = yield* CurrentPerson;
    // Background work such as idle compaction reads tasks for every member.
    if (Option.isNone(store) || !store.value.isShared() || person === undefined) return () => true;
    const members = store.value;
    if (!(yield* members.isActive(person.id))) return () => false;
    return (id: string, action: "manage" | "create" | "cleanup" = "manage") => {
      const owner = members.taskOwner(id);
      // Old tasks without a claim belong to the owner. Deleted ids keep their claim.
      if (owner === undefined) return action === "create" || person.id === OWNER_MEMBER_ID;
      return (
        owner === person.id ||
        (action === "cleanup" &&
          person.id === OWNER_MEMBER_ID &&
          members.member(owner)?.removed === true)
      );
    };
  }),
  ownsDestination: (threadId: ThreadId) =>
    Effect.flatMap(CurrentPerson, (person) =>
      Option.isNone(store) || !store.value.isShared() || person === undefined
        ? Effect.succeed(true)
        : Effect.map(store.value.memberThread(threadId), (thread) => thread.memberId === person.id),
    ),
  claim: (taskId: string) =>
    Option.isNone(store)
      ? Effect.void
      : Effect.flatMap(CurrentPerson, (person) =>
          store.value.claimTask(taskId, person?.id ?? OWNER_MEMBER_ID),
        ),
  runAsOwner:
    (taskId: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Option.isNone(store)
        ? effect
        : runAs(store.value.personOf(store.value.taskOwner(taskId) ?? OWNER_MEMBER_ID))(effect),
  /** A removed person's tasks stay, but must do nothing: not even run a check script. */
  mayRun: (taskId: string) =>
    Option.isNone(store) || !store.value.isShared()
      ? Effect.succeed(true)
      : store.value.isActive(store.value.taskOwner(taskId) ?? OWNER_MEMBER_ID),
}));
