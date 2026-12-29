import type { FollowGraph } from "./follows.ts";
import {
  memberOf,
  memberThreadOf,
  type MultiplayerState,
  type ThreadAccess,
} from "./multiplayer.ts";
import {
  AuthOrchestrationReadScope,
  type AuthSessionState,
  AuthThreadWatchScope,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { MemberId, type MultiplayerPeople, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { spokeAt } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { parseThreadKey, threadKey } from "./entities.ts";
import type { createMultiplayerAtoms } from "./multiplayer.ts";
import type { EnvironmentThreadShell } from "./models.ts";

export const watchLabel = (watching: boolean) =>
  watching ? msg("Unwatch thread") : msg("Watch thread");
export const watchingLabel = msg({ context: "list of threads watched by the viewer" })`Watching`;
export const watchHint = msg("See new activity without involving your agent.");

/** A watch is a notification preference. Only another person's thread gets a byline and eye. */
export function threadByline(
  other: { readonly name: string } | null | undefined,
  invited: boolean,
  watch: "unread" | "watching" | null,
  readOnlyLabel: string,
) {
  const readOnly = other != null || invited;
  const watching = readOnly && watch !== null;
  const name = other?.name.trim();
  const owner = name ? memberHandle(name) : readOnlyLabel;
  const prefix = readOnly ? (watch === "unread" ? "● " : "") + owner + " · " : "";
  return { readOnly, watching, prefix };
}

const Watch = Schema.Struct({
  environmentId: EnvironmentId,
  memberId: MemberId,
  threadId: ThreadId,
  seen: Schema.Finite,
});
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Watch)));

const watchKey = (ref: ScopedThreadRef, memberId: MemberId) =>
  JSON.stringify([ref.environmentId, ref.threadId, memberId]);
type Watches = ReadonlyMap<string, typeof Watch.Type>;

const idle = Atom.make(undefined);
const unavailable = Atom.make(null);

/** Older servers keep using local preferences. Never upload a stale list on reconnect. */
export function createThreadWatches(input: {
  readonly read: () => string | null | undefined;
  readonly subscribe?: (refresh: () => void) => () => void;
  readonly write: (json: string) => void | Promise<void>;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly sessionStateAtom: (
    id: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly configValueAtom: (id: EnvironmentId) => Atom.Atom<{
    readonly environment: {
      readonly label: string;
      readonly capabilities: { readonly multiplayer?: boolean | undefined };
    };
  } | null>;
  readonly watchSync?: ReturnType<typeof createMultiplayerAtoms>["watchSync"];
  readonly peopleAtom: (id: EnvironmentId) => Atom.Atom<MultiplayerPeople | null>;
  readonly watchedThreadShellAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<EnvironmentThreadShell | null>;
}) {
  let writes = Promise.resolve();
  const watches = Atom.writable(
    (get): Watches => {
      if (input.subscribe) get.addFinalizer(input.subscribe(() => get.refreshSelf()));
      try {
        const items = Option.getOrElse(decode(input.read()), () => []);
        return new Map(items.map((item) => [watchKey(item, item.memberId), item]));
      } catch {
        return new Map();
      }
    },
    (ctx, next: Watches) => {
      ctx.setSelf(next);
      // Mobile file writes may complete out of order. If storage is unavailable keep the session choice.
      writes = writes
        .then(() => input.write(JSON.stringify([...next.values()])))
        .catch(() => undefined);
    },
  ).pipe(Atom.keepAlive);

  const environmentLabel = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(input.configValueAtom(id))?.environment.label),
  );

  const viewer = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      if (!get(input.connectedEnvironmentIdsAtom).includes(id)) return null;
      const session = get(input.sessionStateAtom(id));
      if (
        !AsyncResult.isSuccess(session) ||
        !(
          sessionGrantsScope(session.value, AuthOrchestrationReadScope) ||
          sessionGrantsScope(session.value, AuthThreadWatchScope)
        )
      )
        return null;
      const config = get(input.configValueAtom(id));
      if (!config) return null;
      if (!config.environment.capabilities.multiplayer) return OWNER_MEMBER_ID;
      const people = get(input.peopleAtom(id));
      if (
        !people ||
        (people.shared && !people.members.some((m) => m.id === people.me && !m.removed))
      )
        return null;
      return people.me;
    }),
  );

  const byEnvironment = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const memberId = get(viewer(id));
      if (!memberId) return null;
      const sync = input.watchSync;
      const remote =
        sync && get(input.configValueAtom(id))?.environment.capabilities.multiplayer
          ? get(sync.watchesAtom(id))
          : null;
      if (sync && remote) {
        if (remote.memberId !== memberId || !get(sync.permissionAtom(id))) return null;
        return { memberId, seen: remote.seen, sync };
      }
      const seen = new Map<ThreadId, number>();
      for (const item of get(watches).values()) {
        if (item.environmentId === id && item.memberId === memberId)
          seen.set(item.threadId, item.seen);
      }
      return { memberId, seen, sync: null };
    }),
  );

  const current = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const list = get(byEnvironment(ref.environmentId));
      if (list === null) return null;
      const thread = get(input.watchedThreadShellAtom(ref));
      if (!thread || thread.archivedAt != null || thread.source.deletedAt != null) return null;
      const seen = list.seen.get(ref.threadId);
      const at = spokeAt(thread.source)?.epochMilliseconds ?? 0;
      return {
        ref,
        thread,
        memberId: list.memberId,
        sync: list.sync,
        registry: get.registry,
        watching: seen !== undefined,
        at,
        unread: seen !== undefined && at > seen,
      };
    });
  });

  const status = Atom.family((key: string) =>
    Atom.writable(
      (get) => {
        const value = get(current(key));
        return value === null ? null : value.watching;
      },
      (ctx, action: "watch" | "unwatch" | "read") => {
        const value = ctx.get(current(key));
        if (
          !value ||
          (action === "read" && !value.unread) ||
          (action === "watch" && value.watching) ||
          (action === "unwatch" && !value.watching)
        )
          return;
        if (value.sync) {
          void value.sync.change(value.registry, value.ref.environmentId, {
            type: "thread.watch",
            threadId: value.ref.threadId,
            action,
            through: value.at,
          });
          return;
        }
        const next = new Map(ctx.get(watches));
        const id = watchKey(value.ref, value.memberId);
        if (action === "unwatch") next.delete(id);
        else next.set(id, { ...value.ref, memberId: value.memberId, seen: value.at });
        ctx.set(watches, next);
      },
    ),
  );

  const rowsAtom = Atom.make((get) => {
    const rows = get(input.connectedEnvironmentIdsAtom).flatMap((environmentId) => {
      const list = get(byEnvironment(environmentId));
      const environment = get(environmentLabel(environmentId));
      if (!list || !environment) return [];
      return [...list.seen.keys()].flatMap((threadId) => {
        const value = get(current(threadKey({ environmentId, threadId })));
        return value
          ? [
              {
                thread: value.thread,
                ref: value.ref,
                environment,
                unread: value.unread,
                at: value.at,
              },
            ]
          : [];
      });
    });
    return rows.sort((a, b) => b.at - a.at);
  });

  function createReader(viewing?: Atom.Atom<boolean>) {
    const reader = Atom.family((key: string) =>
      Atom.make((get) => {
        const { registry } = get;
        const read = () => {
          if ((!viewing || registry.get(viewing)) && registry.get(current(key))?.unread)
            registry.set(status(key), "read");
        };
        get.subscribe(current(key), read, { immediate: true });
        if (viewing) get.subscribe(viewing, read);
      }).pipe(Atom.setIdleTTL(0)),
    );
    return (ref: ScopedThreadRef | null) => (ref ? reader(threadKey(ref)) : idle);
  }

  const indicators = Atom.make(
    (get) =>
      new Map(
        get(rowsAtom).map(({ ref, unread }) => [
          threadKey(ref),
          unread ? ("unread" as const) : ("watching" as const),
        ]),
      ),
  );
  const indicator = Atom.family((key: string) =>
    Atom.make((get) => get(indicators).get(key) ?? null),
  );
  return {
    indicator: (ref: ScopedThreadRef) => indicator(threadKey(ref)),
    rowsAtom,
    createReader,
    status: (ref: ScopedThreadRef) => status(threadKey(ref)),
    watching: (ref: ScopedThreadRef | null) => (ref ? status(threadKey(ref)) : unavailable),
  };
}

/** A watch can point outside the ordinary list, including a single-thread invitation. */
export function withWatchedThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  watched: ReadonlyArray<{
    readonly thread: EnvironmentThreadShell;
    readonly ref: ScopedThreadRef;
  }>,
) {
  if (!watched.length) return threads;
  const listed = new Set(
    threads.map(({ environmentId, id }) => threadKey({ environmentId, threadId: id })),
  );
  const extra = watched.filter(({ ref }) => !listed.has(threadKey(ref)));
  return extra.length ? [...threads, ...extra.map((row) => row.thread)] : threads;
}

export type MemberProfileRef = {
  environmentId: EnvironmentId;
  memberId: MemberId;
};
export function memberHandle(name: string) {
  return "@" + name.trim().replace(/^@+/, "");
}
export function createMemberProfile(input: {
  connectedEnvironmentIdsAtom: Atom.Atom<readonly EnvironmentId[]>;
  stateAtom: (id: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  accessAtom: (id: EnvironmentId) => Atom.Atom<ThreadAccess | null>;
  graphAtom: (id: EnvironmentId) => Atom.Atom<FollowGraph | null>;
  shellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  watches: Atom.Atom<readonly { ref: ScopedThreadRef; thread: EnvironmentThreadShell }[]>;
}) {
  const profiles = Atom.family((key: string) =>
    Atom.make((get) => {
      const { environmentId, memberId } = JSON.parse(key) as MemberProfileRef;
      const state = get(input.stateAtom(environmentId));
      const member = state && memberOf(state, memberId);
      if (!state || !member || memberId === state.people.me) return null;
      const handle = memberHandle(member.name);
      const theirs = (id: ThreadId) => memberThreadOf(state, id).memberId === memberId;
      const watching = get(input.watches)
        .filter((w) => w.ref.environmentId === environmentId && theirs(w.ref.threadId))
        .map((w) => ({ key: threadKey(w.ref), ref: w.ref, title: w.thread.title }));
      const links: { key: string; ref: ScopedThreadRef; title: string; detail: string }[] = [];
      for (const id of get(input.connectedEnvironmentIdsAtom)) {
        const graph = get(input.graphAtom(id));
        if (!graph) continue;
        const local = get(input.stateAtom(id));
        for (const f of graph.follows) {
          if (f.status !== "active" && f.status !== "unreachable") continue;
          const sourceId = f.sourceEnvironmentId ?? id;
          if (sourceId !== environmentId && id !== environmentId) continue;
          const mine = !local || memberThreadOf(local, f.threadId).memberId === local.people.me;
          const source = get(input.stateAtom(sourceId));
          const sourceMine =
            !source || memberThreadOf(source, f.sourceThreadId).memberId === source.people.me;
          const outgoing = mine && sourceId === environmentId && theirs(f.sourceThreadId);
          const incoming = sourceMine && id === environmentId && theirs(f.threadId);
          if (!outgoing && !incoming) continue;
          const follower = { environmentId: id, threadId: f.threadId };
          const followed = { environmentId: sourceId, threadId: f.sourceThreadId };
          const left = get(input.shellAtom(follower)),
            right = get(input.shellAtom(followed));
          if (!left || !right) continue;
          links.push({
            key: JSON.stringify([threadKey(follower), threadKey(followed)]),
            ref: follower,
            title: (incoming ? handle + " · " : "") + left.title,
            detail: (outgoing ? handle + " · " : "") + right.title,
          });
        }
      }
      const shared = (get(input.accessAtom(environmentId))?.entries ?? [])
        .filter(
          (e) =>
            e.kind === "invited" &&
            e.memberId === memberId &&
            memberThreadOf(state, e.threadId).memberId === state.people.me,
        )
        .map((e) => ({
          key: e.id,
          title: e.threadTitle,
          ref: { environmentId, threadId: e.threadId },
        }));
      return { handle, watching, links, shared };
    }).pipe(Atom.setIdleTTL(0)),
  );
  return ({ environmentId, memberId }: MemberProfileRef) =>
    profiles(JSON.stringify({ environmentId, memberId }));
}
