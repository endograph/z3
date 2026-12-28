import {
  AuthOrchestrationReadScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { MemberId, type MultiplayerPeople, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { parseThreadKey, threadKey } from "./entities.ts";
import { spokeAt } from "./follows.ts";
import type { EnvironmentThreadShell } from "./models.ts";

export const watchLabel = (watching: boolean) =>
  watching ? msg("Unwatch thread") : msg("Watch thread");
export const watchingLabel = msg({ context: "list of threads watched on this device" })`Watching`;
export const watchHint = msg("See new activity on this device without involving your agent.");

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

/** Device preferences only. Neither a thread detail subscription nor a server command belongs here. */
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
  readonly peopleAtom: (id: EnvironmentId) => Atom.Atom<MultiplayerPeople | null>;
  readonly quietThreadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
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
        !sessionGrantsScope(session.value, AuthOrchestrationReadScope)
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

  const current = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const memberId = get(viewer(ref.environmentId));
      if (memberId === null) return null;
      const thread = get(input.quietThreadShellAtom(ref));
      if (!thread || thread.archivedAt != null || thread.source.deletedAt != null) return null;
      const watch = get(watches).get(watchKey(ref, memberId));
      const at = spokeAt(thread.source)?.epochMilliseconds ?? 0;
      return { ref, thread, memberId, watch, at, unread: watch !== undefined && at > watch.seen };
    });
  });

  const status = Atom.family((key: string) =>
    Atom.writable(
      (get) => {
        const value = get(current(key));
        return value === null ? null : value.watch !== undefined;
      },
      (ctx, action: "watch" | "unwatch" | "read") => {
        const value = ctx.get(current(key));
        if (
          !value ||
          (action === "read" && !value.unread) ||
          (action === "watch" && value.watch) ||
          (action === "unwatch" && !value.watch)
        )
          return;
        const next = new Map(ctx.get(watches));
        const id = watchKey(value.ref, value.memberId);
        if (action === "unwatch") next.delete(id);
        else next.set(id, { ...value.ref, memberId: value.memberId, seen: value.at });
        ctx.set(watches, next);
      },
    ),
  );

  const rowsAtom = Atom.make((get) => {
    const rows = [...get(watches).values()].flatMap((item) => {
      if (get(viewer(item.environmentId)) !== item.memberId) return [];
      const value = get(current(threadKey(item)));
      const environment = get(environmentLabel(item.environmentId));
      if (!value || !environment) return [];
      return [
        { thread: value.thread, ref: value.ref, environment, unread: value.unread, at: value.at },
      ];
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

  return {
    rowsAtom,
    createReader,
    status: (ref: ScopedThreadRef) => status(threadKey(ref)),
    watching: (ref: ScopedThreadRef | null) => (ref ? status(threadKey(ref)) : unavailable),
  };
}
