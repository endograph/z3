// oxlint-disable effecttsgo/node-builtin-import -- hashes of link codes.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MemberId,
  MemberLinkAccess,
  type MemberThread,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import {
  type ExecutionAccount,
  ExecutionIdentity,
  ExecutionThread,
  runAs,
} from "@t3tools/shared/executionIdentity";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadFollows from "../orchestration-v2/ThreadFollows.ts";
import { makeHome, useServerHome } from "./ExecutionIdentity.ts";
import { checkHost } from "./HostCheck.ts";

const MEMBER_SUBJECT_PREFIX = "member:";
/** The server's own commands work for nobody in particular, so their folder never gets a login. */
const SERVER_HOME_ID = "server";

export const memberSubject = (id: MemberId) => `${MEMBER_SUBJECT_PREFIX}${id}`;
/** Work nobody can be named for. It is refused instead of guessed at. */
const NOBODY = MemberId.make("nobody");

// Only environment sessions carry this grant. A guest share or a person's ID cannot select
// an account. Ordinary paired devices and custom CLI subjects belong to the owner.
export const memberOfSession = ({ subject }: Pick<AuthenticatedSession, "sessionId" | "subject">) =>
  subject.startsWith(MEMBER_SUBJECT_PREFIX)
    ? MemberId.make(subject.slice(MEMBER_SUBJECT_PREFIX.length))
    : subject === "mcp-client"
      ? NOBODY
      : OWNER_MEMBER_ID;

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
}

const isLinkAccess = Schema.is(MemberLinkAccess);
const toBinding = (row: {
  readonly member_id: string;
  readonly environment_id: string;
  readonly label: string;
  readonly access: string;
}): LinkBinding => ({
  memberId: MemberId.make(row.member_id),
  environmentId: EnvironmentId.make(row.environment_id),
  label: row.label,
  access: isLinkAccess(row.access) ? row.access : "read-only",
});

export type StoreChange =
  | { readonly type: "people" }
  | { readonly type: "thread"; readonly thread: MemberThread };

/**
 * Earlier builds linked one thread per person into a conversation. Those are ordinary threads that
 * follow each other now, with what each agent was already told kept. Going back to such a build
 * finds each thread in a conversation of its own.
 */
const convertConversations = Effect.fn("MultiplayerStore.convertConversations")(function* (
  sql: SqlClient.SqlClient,
) {
  const linked = yield* sql`
    SELECT 1 FROM multiplayer_threads GROUP BY conversation_id HAVING COUNT(*) > 1 LIMIT 1`;
  if (linked.length === 0) return;
  yield* ThreadFollows.createTables(sql);
  yield* sql`
    INSERT OR IGNORE INTO thread_follows (thread_id, source_thread_id)
    SELECT a.thread_id, b.thread_id
    FROM multiplayer_threads a
    JOIN multiplayer_threads b
      ON b.conversation_id = a.conversation_id AND b.thread_id <> a.thread_id
    JOIN orchestration_v2_projection_threads ta
      ON ta.thread_id = a.thread_id AND ta.deleted_at IS NULL
    JOIN orchestration_v2_projection_threads tb
      ON tb.thread_id = b.thread_id AND tb.deleted_at IS NULL`;
  yield* sql`
    INSERT OR IGNORE INTO thread_follows_delivered (thread_id, message_id)
    SELECT thread_id, message_id FROM multiplayer_delivered`;
  yield* sql`UPDATE multiplayer_threads SET conversation_id = thread_id`;
});

/** Typed codes are read without case, spaces or dashes, so they are hashed that way too. */
export const hashLinkCode = (code: string) =>
  NodeCrypto.createHash("sha256")
    .update(code.toUpperCase().replace(/[^0-9A-Z]/g, ""))
    .digest("hex");

// Own tables, outside the numbered migrations, so upstream can add migrations without a clash.
// The build before this one reads multiplayer_invites, os_user, services_user, server_uid,
// conversation_id, participation and delivered when it starts, shared or not. They stay so it
// still can.
const createTables = (sql: SqlClient.SqlClient) =>
  Effect.forEach(
    [
      `CREATE TABLE IF NOT EXISTS multiplayer_environment (
        id INTEGER PRIMARY KEY CHECK (id = 1), shared_at INTEGER NOT NULL,
        services_user TEXT NOT NULL, server_uid INTEGER NOT NULL, instructions TEXT NOT NULL DEFAULT '')`,
      `CREATE TABLE IF NOT EXISTS multiplayer_members (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, os_user TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS multiplayer_invites (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, os_user TEXT NOT NULL,
        requires_approval INTEGER NOT NULL, expires_at INTEGER NOT NULL, claim_hash TEXT, code TEXT,
        device TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open')`,
      `CREATE TABLE IF NOT EXISTS multiplayer_threads (
        thread_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, member_id TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS multiplayer_participation (
        conversation_id TEXT NOT NULL, member_id TEXT NOT NULL, joined INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, member_id))`,
      `CREATE TABLE IF NOT EXISTS multiplayer_delivered (
        thread_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY (thread_id, message_id))`,
      `CREATE TABLE IF NOT EXISTS multiplayer_tasks (task_id TEXT PRIMARY KEY, member_id TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS multiplayer_link_codes (
        code_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, environment_id TEXT NOT NULL,
        label TEXT NOT NULL, access TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS multiplayer_link_sessions (
        session_id TEXT PRIMARY KEY, member_id TEXT NOT NULL, environment_id TEXT NOT NULL,
        label TEXT NOT NULL, access TEXT NOT NULL)`,
    ],
    (statement) => sql.unsafe(statement),
    { discard: true },
  );

/** Makes this environment a shared one, for good. `startShared` decides whether it may be. */
export const recordShared = Effect.fn("MultiplayerStore.recordShared")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* createTables(sql);
  const now = yield* Clock.currentTimeMillis;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        INSERT INTO multiplayer_environment (id, shared_at, services_user, server_uid)
        VALUES (1, ${now}, 'services', ${process.getuid?.() ?? 0})`;
      yield* sql`
        INSERT INTO multiplayer_members (id, name, os_user)
        VALUES (${OWNER_MEMBER_ID}, 'Owner', ${OWNER_MEMBER_ID}) ON CONFLICT(id) DO NOTHING`;
    }),
  );
});

/** Shares an environment nobody has worked in yet, or answers why it cannot be shared. */
export const startShared = Effect.fn("MultiplayerStore.startShared")(function* (
  sql: SqlClient.SqlClient,
  baseDir: string,
) {
  yield* createTables(sql);
  if ((yield* sql`SELECT 1 FROM multiplayer_environment`).length > 0) return null;
  const threads = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads LIMIT 1`;
  if (threads.length > 0) {
    return `Someone already works in ${baseDir}, so it cannot become a shared environment. Use a machine of its own for that, or another --base-dir.`;
  }
  const problem = yield* checkHost(sql, baseDir);
  if (problem === null) yield* recordShared(sql);
  return problem;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const config = yield* ServerConfig.ServerConfig;
  const changes = yield* PubSub.unbounded<StoreChange>();

  yield* createTables(sql);
  yield* sql.withTransaction(convertConversations(sql));

  const environment = (yield* sql<{
    shared_at: number;
    instructions: string;
  }>`SELECT shared_at, instructions FROM multiplayer_environment`)[0];
  const sharedAt = environment?.shared_at ?? null;
  let instructions = environment?.instructions ?? "";

  const members = new Map<MemberId, StoredMember>();
  for (const row of yield* sql<{
    id: string;
    name: string;
    removed: number;
  }>`SELECT id, name, removed FROM multiplayer_members`) {
    const id = MemberId.make(row.id);
    members.set(id, { id, name: row.name, removed: row.removed !== 0 });
  }

  // Beside the server's own data, never in it.
  const homeOf = (id: string) => NodePath.join(config.baseDir, "people", id);
  let problem: string | null = null;
  if (sharedAt !== null) {
    // Before anything that starts work is built on this.
    problem = yield* checkHost(sql, config.baseDir);
    if (problem !== null) yield* Effect.logError("Sharing is held back.", { problem });
    const serverHome = homeOf(SERVER_HOME_ID);
    yield* makeHome(serverHome);
    useServerHome(serverHome);
    for (const member of members.values()) if (!member.removed) yield* makeHome(homeOf(member.id));
    // Earlier builds could share an environment that was in use. What is from before that is the
    // owner's, on record, so that nobody can claim it.
    yield* sql`
      INSERT OR IGNORE INTO multiplayer_threads (thread_id, conversation_id, member_id)
      SELECT thread_id, thread_id, ${OWNER_MEMBER_ID} FROM orchestration_v2_projection_threads
      WHERE created_at < ${DateTime.formatIso(DateTime.makeUnsafe(sharedAt))}`;
  }

  const threads = new Map<ThreadId, MemberThread>();
  for (const row of yield* sql<{ thread_id: string; member_id: string }>`
    SELECT thread_id, member_id FROM multiplayer_threads`) {
    const threadId = ThreadId.make(row.thread_id);
    threads.set(threadId, { threadId, memberId: MemberId.make(row.member_id) });
  }

  const taskOwners = new Map<string, MemberId>();
  for (const row of yield* sql<{ task_id: string; member_id: string }>`
    SELECT task_id, member_id FROM multiplayer_tasks`) {
    taskOwners.set(row.task_id, MemberId.make(row.member_id));
  }

  const linkSessions = new Map<string, LinkBinding>();
  for (const row of yield* sql<{
    session_id: string;
    member_id: string;
    environment_id: string;
    label: string;
    access: string;
  }>`SELECT * FROM multiplayer_link_sessions`) {
    linkSessions.set(row.session_id, toBinding(row));
  }

  const publish = (change: StoreChange) => Effect.asVoid(PubSub.publish(changes, change));
  const peopleChanged = publish({ type: "people" });

  // One live object per person: a session or a running agent sees a removal.
  const accounts = new Map<MemberId, ExecutionAccount>();
  const accountOf = (id: MemberId): ExecutionAccount => {
    const known = accounts.get(id);
    if (known !== undefined) return known;
    const account: ExecutionAccount = {
      memberId: id,
      isOwner: id === OWNER_MEMBER_ID,
      get label() {
        return members.get(id)?.name ?? (id === OWNER_MEMBER_ID ? "The owner" : "This work");
      },
      get home() {
        if (sharedAt === null) return undefined;
        return account.problem === undefined ? homeOf(id) : null;
      },
      get problem() {
        if (problem !== null) return problem;
        const member = members.get(id);
        if (member === undefined) return "Nobody here owns this work, so it cannot run.";
        return member.removed ? `${member.name} was removed from this environment.` : undefined;
      },
    };
    accounts.set(id, account);
    return account;
  };
  const claimThread = Effect.fn("MultiplayerStore.claimThread")(function* (thread: MemberThread) {
    if (sharedAt === null || threads.has(thread.threadId) || thread.memberId === NOBODY) return;
    threads.set(thread.threadId, thread);
    yield* sql`
      INSERT INTO multiplayer_threads (thread_id, conversation_id, member_id)
      VALUES (${thread.threadId}, ${thread.threadId}, ${thread.memberId})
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
      if (sharedAt === null || lineage.length > 32) break;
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
      memberId: memberId ?? (sharedAt === null ? OWNER_MEMBER_ID : NOBODY),
    };
    // Inherited ownership is kept, so deleting the parent cannot orphan the child.
    if (memberId !== undefined && memberId !== NOBODY && lineage.length > 0) {
      yield* claimThread(thread);
    }
    return thread;
  });

  const saveMember = Effect.fn("MultiplayerStore.saveMember")(function* (member: StoredMember) {
    if (!member.removed) yield* makeHome(homeOf(member.id));
    members.set(member.id, member);
    yield* sql`
      INSERT INTO multiplayer_members (id, name, os_user, removed)
      VALUES (${member.id}, ${member.name}, ${member.id}, ${member.removed ? 1 : 0})
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, removed = excluded.removed`;
    yield* peopleChanged;
  }, Effect.orDie);

  return MultiplayerStore.of({
    isShared: () => sharedAt !== null,
    instructions: () => instructions,
    setInstructions: Effect.fn("MultiplayerStore.setInstructions")(function* (text) {
      instructions = text;
      yield* sql`UPDATE multiplayer_environment SET instructions = ${text}`;
      yield* peopleChanged;
    }, Effect.orDie),
    problem: () => problem,
    changes,
    peopleChanged,
    members: () => [...members.values()],
    member: (id) => members.get(id),
    accountOf,
    accountOfThread: Effect.fn("MultiplayerStore.accountOfThread")(function* (threadId) {
      if (sharedAt === null) return accountOf(OWNER_MEMBER_ID);
      return accountOf((yield* memberThread(threadId)).memberId);
    }),
    homeOf,
    saveMember,
    allThreads: () => [...threads.values()],
    isClaimed: (threadId) => threads.has(threadId),
    memberThread,
    claimThread,
    openSessions: new Map(),
    threadsOf: (memberId) => [...threads.values()].filter((entry) => entry.memberId === memberId),
    taskOwner: (taskId) => taskOwners.get(taskId) ?? OWNER_MEMBER_ID,
    claimTask: Effect.fn("MultiplayerStore.claimTask")(function* (taskId, memberId) {
      if (sharedAt === null || taskOwners.has(taskId)) return;
      taskOwners.set(taskId, memberId);
      yield* sql`INSERT INTO multiplayer_tasks (task_id, member_id) VALUES (${taskId}, ${memberId})
        ON CONFLICT(task_id) DO NOTHING`;
    }, Effect.orDie),
    bindLinkCode: Effect.fn("MultiplayerStore.bindLinkCode")(function* (codeHash, binding, ttl) {
      const now = yield* Clock.currentTimeMillis;
      yield* sql`DELETE FROM multiplayer_link_codes WHERE expires_at <= ${now}`;
      yield* sql`
        INSERT INTO multiplayer_link_codes
          (code_hash, member_id, environment_id, label, access, expires_at)
        VALUES (${codeHash}, ${binding.memberId}, ${binding.environmentId}, ${binding.label},
          ${binding.access}, ${now + Duration.toMillis(ttl)})`;
    }, Effect.orDie),
    takeLinkCode: Effect.fn("MultiplayerStore.takeLinkCode")(function* (codeHash) {
      const now = yield* Clock.currentTimeMillis;
      const [row] = yield* sql<{
        member_id: string;
        environment_id: string;
        label: string;
        access: string;
        expires_at: number;
      }>`DELETE FROM multiplayer_link_codes WHERE code_hash = ${codeHash} RETURNING *`;
      if (row === undefined || row.expires_at <= now) return undefined;
      const binding = toBinding(row);
      return members.get(binding.memberId)?.removed === false ? binding : undefined;
    }, Effect.orDie),
    dropLinkCodes: Effect.fn("MultiplayerStore.dropLinkCodes")(function* (memberId) {
      yield* sql`DELETE FROM multiplayer_link_codes WHERE member_id = ${memberId}`;
    }, Effect.orDie),
    bindLinkSession: Effect.fn("MultiplayerStore.bindLinkSession")(function* (sessionId, binding) {
      yield* sql`
        INSERT INTO multiplayer_link_sessions (session_id, member_id, environment_id, label, access)
        VALUES (${sessionId}, ${binding.memberId}, ${binding.environmentId}, ${binding.label},
          ${binding.access})`;
      linkSessions.set(sessionId, binding);
      yield* peopleChanged;
    }, Effect.orDie),
    linkSession: (sessionId) => linkSessions.get(sessionId),
    isActive: (memberId) => members.get(memberId)?.removed === false,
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
    /** Why nobody's work can start, or null. */
    readonly problem: () => string | null;
    readonly changes: PubSub.PubSub<StoreChange>;
    readonly peopleChanged: Effect.Effect<void>;
    readonly members: () => ReadonlyArray<StoredMember>;
    readonly member: (id: MemberId) => StoredMember | undefined;
    readonly accountOf: (id: MemberId) => ExecutionAccount;
    readonly accountOfThread: (threadId: ThreadId) => Effect.Effect<ExecutionAccount>;
    /** The folder that is a person's home. It stays when they are removed. */
    readonly homeOf: (id: MemberId) => string;
    readonly saveMember: (member: StoredMember) => Effect.Effect<void>;
    readonly allThreads: () => ReadonlyArray<MemberThread>;
    readonly isClaimed: (threadId: ThreadId) => boolean;
    readonly memberThread: (threadId: ThreadId) => Effect.Effect<MemberThread>;
    readonly claimThread: (thread: MemberThread) => Effect.Effect<void>;
    /** Provider sessions opened for each person, so removing them ends their agents. */
    readonly openSessions: Map<ProviderSessionId, MemberId>;
    readonly threadsOf: (memberId: MemberId) => ReadonlyArray<MemberThread>;
    readonly taskOwner: (taskId: string) => MemberId;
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
    /** Kept once the session ends, so its threads stay their person's. */
    readonly linkSession: (sessionId: string) => LinkBinding | undefined;
    readonly isActive: (memberId: MemberId) => boolean;
    /** How often a thread's agent has replaced its context with a summary. */
    readonly compactions: (threadId: ThreadId) => Effect.Effect<number>;
  }
>()("t3/multiplayer/MultiplayerStore") {}

export const layer = Layer.effect(MultiplayerStore, make.pipe(Effect.orDie));

/**
 * The session a provider that serves many threads from one process uses for this thread. In a
 * shared environment each person gets their own, since the process holds one login.
 */
export const sharedSessionId = Effect.map(
  Effect.serviceOption(MultiplayerStore),
  (store) => (threadId: ThreadId, sessionId: ProviderSessionId) =>
    Option.isNone(store) || !store.value.isShared()
      ? Effect.succeed(sessionId)
      : Effect.map(store.value.accountOfThread(threadId), (account) =>
          account.home === undefined
            ? sessionId
            : ProviderSessionId.make(`${sessionId}:${account.memberId}`),
        ),
);

const UNKNOWN_MEMBER: ExecutionAccount = {
  memberId: NOBODY,
  label: "This work",
  home: null,
  isOwner: false,
};

/** Runs what a session asked for as the person it was paired to. */
export const runAsMember =
  (memberId: MemberId) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.flatMap(Effect.serviceOption(MultiplayerStore), (store) => {
      if (Option.isSome(store)) return runAs(store.value.accountOf(memberId))(effect);
      return memberId === OWNER_MEMBER_ID ? effect : runAs(UNKNOWN_MEMBER)(effect);
    });

/** The same for an agent signed in from outside, whose session a person's link created. */
export const runAsMcpClient =
  (sessionId: string | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.flatMap(Effect.serviceOption(MultiplayerStore), (store) => {
      if (Option.isNone(store) || !store.value.isShared()) {
        return runAsMember(OWNER_MEMBER_ID)(effect);
      }
      const link = sessionId === undefined ? undefined : store.value.linkSession(sessionId);
      return runAs(store.value.accountOf(link?.memberId ?? NOBODY))(effect);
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
    Option.isNone(store) || !store.value.isShared()
      ? Effect.succeed(null)
      : Effect.map(store.value.accountOfThread(threadId), (account) => account.label),
);

/** Whether a session may act inside a thread; undefined where every session is the owner's. */
export const ownsThread = (memberId: MemberId) =>
  Effect.map(Effect.serviceOption(MultiplayerStore), (store) =>
    Option.isNone(store)
      ? undefined
      : (threadId: string) =>
          store.value.isShared()
            ? Effect.map(
                store.value.memberThread(ThreadId.make(threadId)),
                (thread) => thread.memberId === memberId,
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
        : Effect.flatMap(store.value.accountOfThread(threadId), (account) =>
            runAs(account)(effect).pipe(Effect.provideService(ExecutionThread, threadId)),
          ),
    );

/** Scheduled tasks run as whoever saved them first. */
export const taskOwners = Effect.map(Effect.serviceOption(MultiplayerStore), (store) => ({
  claim: (taskId: string) =>
    Option.isNone(store)
      ? Effect.void
      : Effect.flatMap(ExecutionIdentity, (caller) =>
          store.value.claimTask(
            taskId,
            caller === undefined ? OWNER_MEMBER_ID : MemberId.make(caller.memberId),
          ),
        ),
  runAsOwner:
    (taskId: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Option.isNone(store)
        ? effect
        : runAs(store.value.accountOf(store.value.taskOwner(taskId)))(effect),
}));
