// oxlint-disable effecttsgo/node-builtin-import -- invitation tokens and their hashes.
import * as NodeCrypto from "node:crypto";

import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MemberId,
  type MemberInvite,
  MemberLinkAccess,
  type MemberThread,
  OWNER_MEMBER_ID,
  type Participation,
} from "@t3tools/contracts/multiplayer";
import { type ExecutionAccount, ExecutionIdentity, runAs } from "@t3tools/shared/executionIdentity";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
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
import { shareCheckouts } from "./ExecutionIdentity.ts";
import { checkHost, type HostProblems } from "./HostCheck.ts";

const MEMBER_SUBJECT_PREFIX = "member:";

export const memberSubject = (id: MemberId) => `${MEMBER_SUBJECT_PREFIX}${id}`;
/** Work nobody can be named for. It has no account, so it is refused instead of guessed at. */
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
  readonly osUser: string;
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

interface StoredInvite extends Omit<MemberInvite, "claim" | "expiresAt"> {
  readonly tokenHash: string;
  readonly expiresAt: number;
  readonly claimHash: string | null;
  readonly code: string | null;
  readonly device: string;
  readonly state: "open" | "waiting" | "approved" | "denied";
}

export type StoreChange =
  | { readonly type: "people" }
  /** One is gone, which clients learn from a new snapshot. */
  | { readonly type: "threads" }
  | { readonly type: "thread"; readonly thread: MemberThread }
  | { readonly type: "participation"; readonly participation: Participation };

export interface SharedUpdate {
  readonly messageId: string;
  readonly memberId: MemberId;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export const hashToken = (token: string) =>
  NodeCrypto.createHash("sha256").update(token).digest("hex");
/** Typed codes are read without case, spaces or dashes, so they are hashed that way too. */
export const hashLinkCode = (code: string) =>
  hashToken(code.toUpperCase().replace(/[^0-9A-Z]/g, ""));
export const newToken = () => NodeCrypto.randomBytes(24).toString("base64url");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const config = yield* ServerConfig.ServerConfig;
  const changes = yield* PubSub.unbounded<StoreChange>();

  // Own tables, outside the numbered migrations, so upstream can add migrations without a clash.
  yield* Effect.forEach(
    [
      `CREATE TABLE IF NOT EXISTS multiplayer_environment (
        id INTEGER PRIMARY KEY CHECK (id = 1), shared_at INTEGER NOT NULL,
        services_user TEXT NOT NULL, server_uid INTEGER NOT NULL, instructions TEXT NOT NULL DEFAULT '')`,
      `CREATE TABLE IF NOT EXISTS multiplayer_members (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, os_user TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0)`,
      // Who had each Linux account last. Null for shared services.
      `CREATE TABLE IF NOT EXISTS multiplayer_accounts (os_user TEXT PRIMARY KEY, name TEXT)`,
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

  const environment = (yield* sql<{
    shared_at: number;
    services_user: string;
    server_uid: number;
    instructions: string;
  }>`SELECT shared_at, services_user, server_uid, instructions FROM multiplayer_environment`)[0];
  let sharedAt = environment?.shared_at ?? null;
  let servicesUser = environment?.services_user ?? null;
  let instructions = environment?.instructions ?? "";

  const members = new Map<MemberId, StoredMember>();
  for (const row of yield* sql<{
    id: string;
    name: string;
    os_user: string;
    removed: number;
  }>`SELECT id, name, os_user, removed FROM multiplayer_members`) {
    const id = MemberId.make(row.id);
    members.set(id, { id, name: row.name, osUser: row.os_user, removed: row.removed !== 0 });
  }

  const assigned = new Map<string, string | null>();
  for (const row of yield* sql<{ os_user: string; name: string | null }>`
    SELECT os_user, name FROM multiplayer_accounts`) {
    assigned.set(row.os_user, row.name);
  }
  const assign = Effect.fn("MultiplayerStore.assign")(function* (
    osUser: string,
    name: string | null,
  ) {
    assigned.set(osUser, name);
    yield* sql`INSERT INTO multiplayer_accounts (os_user, name) VALUES (${osUser}, ${name})
      ON CONFLICT(os_user) DO UPDATE SET name = excluded.name`;
  }, Effect.orDie);

  let problems: HostProblems = { environment: null, accounts: new Map() };
  const problemOf = (osUser: string | null) =>
    problems.environment ?? (osUser === null ? null : (problems.accounts.get(osUser) ?? null));
  if (environment !== undefined) {
    // Before anything that starts work is built on this.
    problems = yield* checkHost(
      sql,
      config,
      [...members.values()].flatMap((member) => (member.removed ? [] : member.osUser)),
      servicesUser,
      environment.server_uid,
    );
    for (const problem of [problems.environment, ...problems.accounts.values()]) {
      if (problem !== null) yield* Effect.logError("Sharing is held back.", { problem });
    }
  }

  const threads = new Map<ThreadId, MemberThread>();
  const conversations = new Map<ThreadId, Map<MemberId, MemberThread>>();
  const index = (thread: MemberThread) => {
    threads.set(thread.threadId, thread);
    const linked = conversations.get(thread.conversationId) ?? new Map();
    // A person's fork or subtask starts a conversation of its own, so one thread each.
    if (!linked.has(thread.memberId)) linked.set(thread.memberId, thread);
    conversations.set(thread.conversationId, linked);
  };
  for (const row of yield* sql<{ thread_id: string; conversation_id: string; member_id: string }>`
    SELECT thread_id, conversation_id, member_id FROM multiplayer_threads ORDER BY rowid`) {
    index({
      threadId: ThreadId.make(row.thread_id),
      conversationId: ThreadId.make(row.conversation_id),
      memberId: MemberId.make(row.member_id),
    });
  }

  const participation = new Map<ThreadId, Map<MemberId, boolean>>();
  for (const row of yield* sql<{ conversation_id: string; member_id: string; joined: number }>`
    SELECT conversation_id, member_id, joined FROM multiplayer_participation`) {
    const conversationId = ThreadId.make(row.conversation_id);
    const entries = participation.get(conversationId) ?? new Map();
    entries.set(MemberId.make(row.member_id), row.joined !== 0);
    participation.set(conversationId, entries);
  }

  const invites = new Map<string, StoredInvite>();
  for (const row of yield* sql<{
    id: string;
    token_hash: string;
    name: string;
    os_user: string;
    requires_approval: number;
    expires_at: number;
    claim_hash: string | null;
    code: string | null;
    device: string;
    state: string;
  }>`SELECT * FROM multiplayer_invites`) {
    invites.set(row.id, {
      id: row.id,
      tokenHash: row.token_hash,
      name: row.name,
      osUser: row.os_user,
      requiresApproval: row.requires_approval !== 0,
      expiresAt: row.expires_at,
      claimHash: row.claim_hash,
      code: row.code,
      device: row.device,
      state: row.state as StoredInvite["state"],
    });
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

  if (sharedAt !== null) shareCheckouts();
  const publish = (change: StoreChange) => Effect.asVoid(PubSub.publish(changes, change));
  const peopleChanged = publish({ type: "people" });

  // One live object per person: a session or a running agent sees a changed account or a removal.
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
      get osUser() {
        if (sharedAt === null) return undefined;
        const member = members.get(id);
        if (member === undefined || member.removed) return null;
        return problemOf(member.osUser) === null ? member.osUser : null;
      },
      get problem() {
        const member = members.get(id);
        return (member === undefined ? null : problemOf(member.osUser)) ?? undefined;
      },
    };
    accounts.set(id, account);
    return account;
  };
  const servicesAccount: ExecutionAccount = {
    memberId: "services",
    label: "Project services",
    isOwner: false,
    get osUser() {
      return problemOf(servicesUser) === null ? (servicesUser ?? undefined) : null;
    },
    get problem() {
      return problemOf(servicesUser) ?? undefined;
    },
  };

  const claimThread = Effect.fn("MultiplayerStore.claimThread")(function* (thread: MemberThread) {
    if (sharedAt === null || threads.has(thread.threadId) || thread.memberId === NOBODY) return;
    index(thread);
    yield* sql`
      INSERT INTO multiplayer_threads (thread_id, conversation_id, member_id)
      VALUES (${thread.threadId}, ${thread.conversationId}, ${thread.memberId})
      ON CONFLICT(thread_id) DO NOTHING`;
    yield* publish({ type: "thread", thread });
  }, Effect.orDie);

  /**
   * Whose thread this is. Threads from before sharing are the owner's; one started by another
   * thread, such as a delegated task, belongs to whoever that thread belongs to, and one a linked
   * environment started to whoever linked it.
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
        found.createdAt.epochMilliseconds < sharedAt
          ? OWNER_MEMBER_ID
          : found.linkOrigin === undefined
            ? undefined
            : linkSessions.get(found.linkOrigin.sessionId)?.memberId;
      break;
    }
    const thread: MemberThread = {
      threadId,
      conversationId: threadId,
      memberId: memberId ?? (sharedAt === null ? OWNER_MEMBER_ID : NOBODY),
    };
    // Inherited ownership is kept, so deleting the parent cannot orphan the child.
    if (memberId !== undefined && memberId !== NOBODY && lineage.length > 0) {
      yield* claimThread(thread);
    }
    return thread;
  });

  const forgetThread = Effect.fn("MultiplayerStore.forgetThread")(function* (thread: MemberThread) {
    threads.delete(thread.threadId);
    const linked = conversations.get(thread.conversationId);
    if (linked?.get(thread.memberId)?.threadId === thread.threadId) linked.delete(thread.memberId);
    yield* sql`DELETE FROM multiplayer_threads WHERE thread_id = ${thread.threadId}`;
    yield* publish({ type: "threads" });
  }, Effect.orDie);

  const setParticipation = Effect.fn("MultiplayerStore.setParticipation")(function* (
    entry: Participation,
  ) {
    const entries = participation.get(entry.conversationId) ?? new Map<MemberId, boolean>();
    if (entries.get(entry.memberId) === entry.joined) return;
    entries.set(entry.memberId, entry.joined);
    participation.set(entry.conversationId, entries);
    yield* sql`
      INSERT INTO multiplayer_participation (conversation_id, member_id, joined)
      VALUES (${entry.conversationId}, ${entry.memberId}, ${entry.joined ? 1 : 0})
      ON CONFLICT(conversation_id, member_id) DO UPDATE SET joined = excluded.joined`;
    yield* publish({ type: "participation", participation: entry });
  }, Effect.orDie);

  const saveMember = Effect.fn("MultiplayerStore.saveMember")(function* (member: StoredMember) {
    members.set(member.id, member);
    if (!member.removed) yield* assign(member.osUser, member.name);
    yield* sql`
      INSERT INTO multiplayer_members (id, name, os_user, removed)
      VALUES (${member.id}, ${member.name}, ${member.osUser}, ${member.removed ? 1 : 0})
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, os_user = excluded.os_user,
        removed = excluded.removed`;
    yield* peopleChanged;
  }, Effect.orDie);

  const saveInvite = Effect.fn("MultiplayerStore.saveInvite")(function* (invite: StoredInvite) {
    invites.set(invite.id, invite);
    yield* sql`
      INSERT INTO multiplayer_invites
        (id, token_hash, name, os_user, requires_approval, expires_at, claim_hash, code, device, state)
      VALUES (${invite.id}, ${invite.tokenHash}, ${invite.name}, ${invite.osUser},
        ${invite.requiresApproval ? 1 : 0}, ${invite.expiresAt}, ${invite.claimHash}, ${invite.code},
        ${invite.device}, ${invite.state})
      ON CONFLICT(id) DO UPDATE SET claim_hash = excluded.claim_hash, code = excluded.code,
        device = excluded.device, state = excluded.state`;
    yield* peopleChanged;
  }, Effect.orDie);

  return MultiplayerStore.of({
    isShared: () => sharedAt !== null,
    servicesUser: () => servicesUser,
    instructions: () => instructions,
    setInstructions: Effect.fn("MultiplayerStore.setInstructions")(function* (text) {
      instructions = text;
      yield* sql`UPDATE multiplayer_environment SET instructions = ${text}`;
      yield* peopleChanged;
    }, Effect.orDie),
    problemOf,
    checkHost: Effect.fn("MultiplayerStore.checkHost")(function* (people, services) {
      return yield* checkHost(sql, config, people, services);
    }),
    changes,
    peopleChanged,
    hasThreads: sql`
      SELECT 1 FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL LIMIT 1`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.orDie,
    ),
    members: () => [...members.values()],
    assignedAccounts: () => assigned,
    member: (id) => members.get(id),
    accountOf,
    servicesAccount,
    accountOfThread: Effect.fn("MultiplayerStore.accountOfThread")(function* (threadId) {
      if (sharedAt === null) return accountOf(OWNER_MEMBER_ID);
      return accountOf((yield* memberThread(threadId)).memberId);
    }),
    share: Effect.fn("MultiplayerStore.share")(function* (owner, nextServicesUser, checked) {
      sharedAt ??= yield* Clock.currentTimeMillis;
      servicesUser = nextServicesUser;
      problems = checked;
      shareCheckouts();
      yield* sql`
        INSERT INTO multiplayer_environment (id, shared_at, services_user, server_uid)
        VALUES (1, ${sharedAt}, ${servicesUser}, ${process.getuid?.() ?? 0})
        ON CONFLICT(id) DO UPDATE SET services_user = excluded.services_user,
          server_uid = excluded.server_uid`.pipe(Effect.orDie);
      yield* assign(servicesUser, null);
      yield* saveMember({ ...owner, id: OWNER_MEMBER_ID, removed: false });
    }),
    saveMember,
    allThreads: () => [...threads.values()],
    allParticipation: () =>
      [...participation].flatMap(([conversationId, entries]) =>
        [...entries].map(([memberId, joined]) => ({ conversationId, memberId, joined })),
      ),
    hasJoined: (conversationId, memberId) =>
      participation.get(conversationId)?.get(memberId) ??
      threads.get(conversationId)?.memberId === memberId,
    isClaimed: (threadId) => threads.has(threadId),
    memberThread,
    claimThread,
    forgetThread,
    openSessions: new Map(),
    /** Each person's thread in a conversation; the creator's is the conversation itself. */
    linkedThreads: (conversationId) => [...(conversations.get(conversationId)?.values() ?? [])],
    threadsOf: (memberId) => [...threads.values()].filter((entry) => entry.memberId === memberId),
    setParticipation,
    invites: () => [...invites.values()],
    saveInvite,
    deleteInvite: Effect.fn("MultiplayerStore.deleteInvite")(function* (id) {
      invites.delete(id);
      yield* sql`DELETE FROM multiplayer_invites WHERE id = ${id}`;
      yield* peopleChanged;
    }, Effect.orDie),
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
    pendingUpdates: Effect.fn("MultiplayerStore.pendingUpdates")(function* (threadId, siblings) {
      if (siblings.length === 0) return [];
      const memberByThread = new Map(siblings.map((entry) => [entry.threadId, entry.memberId]));
      // What a person asked, and the last thing their agent said in each finished run.
      const rows = yield* sql<{
        message_id: string;
        thread_id: string;
        role: string;
        text: string;
        created_at: string;
      }>`
        SELECT m.message_id, m.thread_id, m.role, m.created_at,
          json_extract(m.payload_json, '$.text') AS text
        FROM orchestration_v2_projection_messages m
        LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
        WHERE ${sql.in("m.thread_id", [...memberByThread.keys()])}
          AND m.streaming = 0
          AND NOT EXISTS (SELECT 1 FROM multiplayer_delivered d
            WHERE d.thread_id = ${threadId} AND d.message_id = m.message_id)
          AND ((m.role = 'user' AND json_extract(m.payload_json, '$.createdBy') = 'user')
            OR (m.role = 'assistant' AND r.status IN ('completed', 'failed', 'interrupted')
              AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_messages later
                WHERE later.run_id = m.run_id AND later.thread_id = m.thread_id
                  AND later.role = 'assistant'
                  AND (later.created_at, later.message_id) > (m.created_at, m.message_id))))
        ORDER BY m.created_at, m.message_id`;
      return rows.flatMap((row): SharedUpdate[] => {
        const memberId = memberByThread.get(ThreadId.make(row.thread_id));
        return memberId === undefined || !row.text?.trim()
          ? []
          : [
              {
                messageId: row.message_id,
                memberId,
                role: row.role === "user" ? "user" : "assistant",
                text: row.text,
                createdAt: row.created_at,
              },
            ];
      });
    }, Effect.orDie),
    markDelivered: Effect.fn("MultiplayerStore.markDelivered")(function* (threadId, messageIds) {
      yield* Effect.forEach(
        messageIds,
        (messageId) => sql`
          INSERT INTO multiplayer_delivered (thread_id, message_id) VALUES (${threadId}, ${messageId})
          ON CONFLICT DO NOTHING`,
        { discard: true },
      );
    }, Effect.orDie),
  });
});

/** Who shares this environment, and whose thread is whose. Knows no sessions or processes. */
export class MultiplayerStore extends Context.Service<
  MultiplayerStore,
  {
    /** False in a personal environment, where everything here answers "the owner". */
    readonly isShared: () => boolean;
    readonly servicesUser: () => string | null;
    readonly instructions: () => string;
    readonly setInstructions: (text: string) => Effect.Effect<void>;
    /** Why this account's work cannot start, or with null, why nobody's can. */
    readonly problemOf: (osUser: string | null) => string | null;
    readonly checkHost: (
      people: ReadonlyArray<string>,
      servicesUser: string | null,
    ) => Effect.Effect<HostProblems>;
    readonly changes: PubSub.PubSub<StoreChange>;
    readonly peopleChanged: Effect.Effect<void>;
    /** Whether anyone has worked here, shared or not. */
    readonly hasThreads: Effect.Effect<boolean>;
    readonly members: () => ReadonlyArray<StoredMember>;
    /** Every account anyone had here, by who had it last; null for shared services. */
    readonly assignedAccounts: () => ReadonlyMap<string, string | null>;
    readonly member: (id: MemberId) => StoredMember | undefined;
    readonly accountOf: (id: MemberId) => ExecutionAccount;
    readonly servicesAccount: ExecutionAccount;
    readonly accountOfThread: (threadId: ThreadId) => Effect.Effect<ExecutionAccount>;
    readonly share: (
      owner: { readonly name: string; readonly osUser: string },
      servicesUser: string,
      checked: HostProblems,
    ) => Effect.Effect<void>;
    readonly saveMember: (member: StoredMember) => Effect.Effect<void>;
    readonly allThreads: () => ReadonlyArray<MemberThread>;
    readonly allParticipation: () => ReadonlyArray<Participation>;
    /** Whoever started a conversation takes part until they leave. */
    readonly hasJoined: (conversationId: ThreadId, memberId: MemberId) => boolean;
    readonly isClaimed: (threadId: ThreadId) => boolean;
    readonly memberThread: (threadId: ThreadId) => Effect.Effect<MemberThread>;
    readonly claimThread: (thread: MemberThread) => Effect.Effect<void>;
    /** Undoes a claim whose thread could not be created, or was removed without work in it. */
    readonly forgetThread: (thread: MemberThread) => Effect.Effect<void>;
    /** Provider sessions opened for each person, so removing them ends their agents. */
    readonly openSessions: Map<ProviderSessionId, MemberId>;
    readonly linkedThreads: (conversationId: ThreadId) => ReadonlyArray<MemberThread>;
    readonly threadsOf: (memberId: MemberId) => ReadonlyArray<MemberThread>;
    readonly setParticipation: (entry: Participation) => Effect.Effect<void>;
    readonly invites: () => ReadonlyArray<StoredInvite>;
    readonly saveInvite: (invite: StoredInvite) => Effect.Effect<void>;
    readonly deleteInvite: (id: string) => Effect.Effect<void>;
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
    /** What others said that `threadId`'s agent has not been told, oldest first. */
    readonly pendingUpdates: (
      threadId: ThreadId,
      siblings: ReadonlyArray<MemberThread>,
    ) => Effect.Effect<ReadonlyArray<SharedUpdate>>;
    readonly markDelivered: (
      threadId: ThreadId,
      messageIds: ReadonlyArray<string>,
    ) => Effect.Effect<void>;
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
          account.osUser === undefined
            ? sessionId
            : ProviderSessionId.make(`${sessionId}:${account.osUser ?? "nobody"}`),
        ),
);

const UNKNOWN_MEMBER: ExecutionAccount = {
  memberId: NOBODY,
  label: "This work",
  osUser: null,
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
            runAs(account)(effect),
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
