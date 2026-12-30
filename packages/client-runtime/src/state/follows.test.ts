import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID, type ThreadWatchAction } from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import {
  applyMultiplayerEvent,
  applyWatchEvent,
  type MultiplayerState,
} from "./multiplayer.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  createThreadWatches,
  withWatchedThreads,
} from "./threadWatches.ts";

const environmentId = EnvironmentId.make("shared");
const bob = MemberId.make("bob");
const root = ThreadId.make("plan");
const bobs = ThreadId.make("plan:bob");
const other = ThreadId.make("bob-too");
const at = (minute: number) => DateTime.makeUnsafe(`2026-01-01T10:0${minute}:00.000Z`);

const member = (id: MemberId, name: string) => ({
  id,
  name,
  removed: false,
  devices: 1,
});

const state: MultiplayerState = applyMultiplayerEvent(null, {
  type: "snapshot",
  people: {
    shared: true,
    me: bob,
    canManage: true,
    members: [member(OWNER_MEMBER_ID, "Alice"), member(bob, "Bob")],
    instructions: "Be kind.",
    links: [],
  },
  threads: [
    { threadId: root, memberId: OWNER_MEMBER_ID },
    { threadId: bobs, memberId: bob },
    { threadId: other, memberId: bob },
  ],
})!;
const shell = (
  id: ThreadId,
  fields: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  ...v2ThreadShell,
  id,
  itemCount: 2,
  latestUserMessageAt: at(1),
  latestUserAuthoredMessageAt: at(1),
  latestRunId: RunId.make(`run:${id}`),
  latestRunRequestedAt: at(1),
  latestRunCompletedAt: at(2),
  status: "idle",
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: at(3),
  ...fields,
});
it("keeps watches and unread marks private to the viewer and accessible environment across restarts", async () => {
  const registry = AtomRegistry.make();
  const second = EnvironmentId.make("second");
  const ref = { environmentId, threadId: root };
  const connected = Atom.make<ReadonlyArray<EnvironmentId>>([environmentId, second]);
  const people = Atom.make(state.people);
  const session = {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes: ["orchestration:read"],
  } satisfies AuthSessionState;
  const access = Atom.make(AsyncResult.success<AuthSessionState>(session));
  const viewing = Atom.make(false);
  const source = Atom.make(presentThreadShell(environmentId, shell(root)));
  const otherSource = Atom.make(presentThreadShell(second, shell(root)));
  const stored = Promise.withResolvers<string>();
  const create = (json?: string) =>
    createThreadWatches({
      read: () => json,
      write: stored.resolve,
      connectedEnvironmentIdsAtom: connected,
      peopleAtom: () => people,
      sessionStateAtom: () => access,
      configValueAtom: (id) =>
        Atom.make({ environment: { label: id, capabilities: { multiplayer: true } } }),
      watchedThreadShellAtom: ({ environmentId: id }) => (id === second ? otherSource : source),
    });
  registry.set(create().status(ref), "watch");
  const json = await stored.promise;
  expect(JSON.parse(json)).toEqual([{ ...ref, memberId: bob, seen: at(2).epochMilliseconds }]);
  const watches = create(json);
  const rows = () =>
    registry.get(watches.rowsAtom).map(({ ref, unread }) => [ref.environmentId, unread]);
  const unmount = registry.mount(watches.createReader(viewing)(ref));
  registry.set(watches.status({ ...ref, environmentId: second }), "watch");
  expect(rows()).toEqual([
    [environmentId, false],
    [second, false],
  ]);
  registry.set(
    source,
    presentThreadShell(
      environmentId,
      shell(root, { latestUserAuthoredMessageAt: at(4), lastVisitedAt: at(9) }),
    ),
  );
  expect(rows()).toEqual([
    [environmentId, true],
    [second, false],
  ]);
  expect(withWatchedThreads([registry.get(source)], registry.get(watches.rowsAtom))).toEqual([
    registry.get(source),
    registry.get(otherSource),
  ]);
  expect(registry.get(watches.indicator(ref))).toBe("unread");
  registry.set(viewing, true);
  expect(registry.get(watches.indicator(ref))).toBe("watching");
  expect(rows()).toEqual([
    [environmentId, false],
    [second, false],
  ]);
  expect(registry.get(source).source.lastVisitedAt).toEqual(at(9));
  registry.set(
    source,
    presentThreadShell(environmentId, shell(root, { latestRunCompletedAt: at(5) })),
  );
  expect(rows()[0]).toEqual([environmentId, false]);
  registry.set(viewing, false);
  registry.set(
    source,
    presentThreadShell(environmentId, shell(root, { latestRunCompletedAt: at(6) })),
  );
  expect(rows()[0]).toEqual([environmentId, true]);
  registry.set(connected, [second]);
  expect(rows()).toEqual([[second, false]]);
  registry.set(people, { ...state.people, me: OWNER_MEMBER_ID });
  expect(rows()).toEqual([]);
  registry.set(people, {
    ...state.people,
    members: state.people.members.map((m) => ({ ...m, removed: m.id === bob })),
  });
  expect(rows()).toEqual([]);
  registry.set(people, state.people);
  registry.set(access, AsyncResult.success({ ...session, scopes: [] }));
  expect(rows()).toEqual([]);
  expect(registry.get(watches.status({ ...ref, environmentId: second }))).toBeNull();
  registry.set(access, AsyncResult.success(session));
  registry.set(watches.status({ ...ref, environmentId: second }), "unwatch");
  expect(rows()).toEqual([]);
  registry.set(connected, [environmentId, second]);
  expect(rows()).toEqual([[environmentId, true]]);
  unmount();
  registry.dispose();
});

it("uses the signed-in member's snapshot on a fresh device and never replays a stale watch", () => {
  const registry = AtomRegistry.make();
  const ref = { environmentId, threadId: root };
  const people = Atom.make(state.people);
  const snapshot = {
    type: "snapshot",
    people: state.people,
    threads: [],
    watches: [{ threadId: root, seen: 0 }],
  } as const;
  const remote = Atom.make(applyWatchEvent(null, snapshot));
  const viewing = Atom.make(false);
  const actions: ThreadWatchAction[] = [];
  const watches = createThreadWatches({
    read: () => JSON.stringify([{ environmentId, threadId: bobs, memberId: bob, seen: 0 }]),
    write: () => {
      throw new Error("Should not write local preferences");
    },
    connectedEnvironmentIdsAtom: Atom.make([environmentId]),
    peopleAtom: () => people,
    sessionStateAtom: () =>
      Atom.make(
        AsyncResult.success<AuthSessionState>({
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: [],
            sessionMethods: [],
            sessionCookieName: "t3_session",
          },
          scopes: ["orchestration:read", "orchestration:operate"],
        }),
      ),
    configValueAtom: () =>
      Atom.make({ environment: { label: "Commons", capabilities: { multiplayer: true } } }),
    watchedThreadShellAtom: ({ threadId }) =>
      Atom.make(presentThreadShell(environmentId, shell(threadId))),
    watchSync: {
      watchesAtom: () => remote,
      permissionAtom: () => Atom.make(true),
      change: (_, id, action) => {
        expect(id).toBe(environmentId);
        actions.push(action);
        return Promise.resolve(AsyncResult.success({}));
      },
    },
  });
  const unmount = registry.mount(watches.createReader(viewing)(ref));
  const rows = () =>
    registry.get(watches.rowsAtom).map(({ ref, unread }) => [ref.threadId, unread]);
  expect(rows()).toEqual([[root, true]]);
  registry.set(viewing, true);
  expect(actions).toEqual([
    { type: "thread.watch", threadId: root, action: "read", through: at(2).epochMilliseconds },
  ]);
  registry.set(
    remote,
    applyWatchEvent(registry.get(remote), {
      type: "watch",
      threadId: root,
      seen: at(2).epochMilliseconds,
    }),
  );
  expect(rows()).toEqual([[root, false]]);
  registry.set(people, { ...state.people, me: OWNER_MEMBER_ID });
  expect(rows()).toEqual([]);
  registry.set(people, state.people);
  registry.set(
    remote,
    applyWatchEvent(registry.get(remote), { type: "watch", threadId: root, seen: null }),
  );
  expect(rows()).toEqual([]);
  registry.set(remote, applyWatchEvent(registry.get(remote), { ...snapshot, watches: [] }));
  expect(rows()).toEqual([]);
  expect(actions).toHaveLength(1);
  unmount();
  registry.dispose();
});
