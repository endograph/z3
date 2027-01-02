import {
  applyFilter,
  activeFilter,
  defaultFilter,
  emptyList,
  filterChoices,
  workspaceLabel,
  syncChatWorkspaces,
  removeWorkspace,
  workspaceThreads,
  workspaceMenus,
  filterOwnTasks,
  editableGroups,
  ThreadListFilters,
  workspaceSaveState,
} from "./threadWorkspaces.ts";
import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID, type ThreadWatchAction } from "@t3tools/contracts/multiplayer";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import {
  applyThreadFollowsEvent,
  createFollowedActivityAtom,
  createFollowReachAtoms,
  groupConnections,
  connectionLayout,
  followEnvironments,
  followersOf,
  followNeedsAcceptance,
  followPause,
  followRows,
  joinedThreadOf,
  sharedTimelineEntries,
  sourcesOf,
} from "./follows.ts";
import { presentThreadShell } from "./models.ts";
import {
  applyMultiplayerEvent,
  applyWatchEvent,
  type MultiplayerState,
  otherMemberOf,
  recallMultiplayer,
  rememberMultiplayer,
} from "./multiplayer.ts";
import { v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  createMemberProfile,
  createThreadWatches,
  threadByline,
  withWatchedThreads,
} from "./threadWatches.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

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

/** Bob's view: his thread and Alice's plan follow each other. */
const state: MultiplayerState = applyMultiplayerEvent(null, {
  type: "snapshot",
  people: {
    shared: true,
    me: bob,
    canManage: true,
    members: [member(OWNER_MEMBER_ID, "Alice"), member(bob, "Bob")],
    instructions: "Be kind.",
    links: [],
    apps: [],
  },
  threads: [
    { threadId: root, memberId: OWNER_MEMBER_ID },
    { threadId: bobs, memberId: bob },
    { threadId: other, memberId: bob },
  ],
})!;
const follow = (threadId: ThreadId, sourceThreadId: ThreadId) => ({ threadId, sourceThreadId });
const graph = applyThreadFollowsEvent(null, {
  type: "snapshot",
  follows: [follow(bobs, root), follow(root, bobs), follow(other, bobs)],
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
const present = (threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
  threads.map((thread) => presentThreadShell(environmentId, thread));

it("keeps watches under Me, scoped to the selected projects and environments, without duplicating them under Everyone", () => {
  const second = EnvironmentId.make("second");
  const shared = new Map([
    [environmentId, state],
    [second, state],
  ]);
  const [hers, mine] = present([shell(root), shell(bobs)]);
  const rows = [hers!, mine!, presentThreadShell(second, shell(root))];
  const watched = [{ thread: hers!, ref: { environmentId, threadId: root } }];
  const choices = filterChoices(
    [
      { environmentId, label: "Team" },
      { environmentId: second, label: "Team" },
    ],
    [],
    shared,
  );
  const visible = (users: readonly string[]) =>
    workspaceThreads({ ...defaultFilter, users }, rows, shared, watched);
  expect(visible(["me"])).toEqual([mine, hers]);
  expect(visible([])).toEqual(rows);
  expect(visible([choices.users[1]!.key])).toEqual([rows[2]]);
  expect(
    workspaceThreads({ ...defaultFilter, environments: [second] }, rows, shared, watched),
  ).toEqual([]);
  expect(
    workspaceThreads({ ...defaultFilter, projects: ["other"] }, rows, shared, watched),
  ).toEqual([]);
});

const isThreadListFilters = Schema.is(ThreadListFilters);

it("unions project and commons groups without crossing user scopes or repeating watches", () => {
  const second = EnvironmentId.make("second");
  const [hers, mine] = present([shell(root), shell(bobs)]);
  const otherCommons = presentThreadShell(second, shell(root));
  const rows = [hers!, mine!, otherCommons];
  const shared = new Map([
    [environmentId, state],
    [second, state],
  ]);
  const watched = [{ thread: hers!, ref: { environmentId, threadId: root } }];
  const project = {
    ...defaultFilter,
    projects: [JSON.stringify([environmentId, mine!.projectId])],
  };
  const commons = { ...defaultFilter, users: [], environments: [second] };
  const filter = { ...project, or: [commons] };
  expect(workspaceThreads(filter, rows, shared, [])).toEqual([mine, otherCommons]);
  expect(workspaceThreads(filter, rows, shared, watched)).toEqual([mine, otherCommons, hers]);
  expect(
    workspaceThreads({ ...filter, users: [], or: [commons, project] }, rows, shared, watched),
  ).toEqual(rows);
  expect(filterOwnTasks({ ...filter, users: ["someone"] }, rows)).toEqual([otherCommons]);
  const saved = applyFilter(emptyList, filter, "Both");
  expect(isThreadListFilters(JSON.parse(JSON.stringify(saved)))).toBe(true);
  expect(editableGroups(activeFilter(saved)).map((entry) => entry.group)).toEqual([
    project,
    commons,
  ]);
  const reversed = applyFilter(saved, { ...commons, or: [project] });
  expect(reversed.environmentId).toBeNull();
  expect(workspaceLabel(reversed, { home: "Home", custom: "Custom" })).toBe("Both");
});

it("suggests unique workspace names and combines consecutive menu picks", () => {
  const second = EnvironmentId.make("second");
  const choices = filterChoices(
    [
      { environmentId, label: "Team" },
      { environmentId: second, label: "Studio" },
    ],
    [],
    new Map(),
  );
  const labels = {
    me: "Me",
    everyone: "Everyone",
    allProjects: "All projects",
    allEnvironments: "All environments",
  };
  const menu = workspaceMenus(defaultFilter, choices, labels).environments;
  const team = menu.select(environmentId);
  const both = menu.select(second, team);
  expect(both.environments).toEqual([environmentId, second]);
  const existing = applyFilter(emptyList, both, "Team");
  expect(workspaceSaveState(existing, editableGroups(team), "  ", choices, labels)).toMatchObject({
    resolvedName: "Team (2)",
    canApply: true,
  });
  expect(
    workspaceSaveState(existing, editableGroups(team), "Custom", choices, labels).resolvedName,
  ).toBe("Custom");
  expect(
    workspaceSaveState(existing, editableGroups(team), null, choices, labels).resolvedName,
  ).toBeUndefined();
});

it("keeps local views and follows a selected server view by owner and id across edits and deletion", () => {
  const local = applyFilter(emptyList, { ...defaultFilter, users: [] }, "Team");
  const other = EnvironmentId.make("other");
  const config = (label: string, name: string, users: readonly "me"[]) => ({
    environment: { label },
    settings: {
      chatWorkspaces: [
        {
          id: "view",
          name,
          groups: [
            { users, environments: [environmentId], projects: [] },
            { users: [], environments: [other], projects: [] },
          ],
        },
      ],
    },
  });
  const sources = new Map([
    [environmentId, config("One", "Team", ["me"])],
    [other, config("Two", "Team", [])],
  ]);
  const merged = syncChatWorkspaces(local, sources);
  expect(merged.saved?.length).toBe(3);
  expect(syncChatWorkspaces(merged, sources)).toBe(merged);
  const chosen = merged.saved![1]!;
  const active = applyFilter(merged, chosen.filter, undefined, chosen.serverKey);
  sources.set(environmentId, config("One", "Revised", []));
  const revised = syncChatWorkspaces(active, sources);
  expect(workspaceLabel(revised, { home: "Home", custom: "Custom" })).toBe("Revised");
  expect(activeFilter(revised).users).toEqual([]);
  expect(activeFilter(revised).or?.[0]?.environments).toEqual([other]);
  expect(syncChatWorkspaces(revised, new Map())).toBe(revised);
  const deleted = syncChatWorkspaces(
    revised,
    new Map([[environmentId, { environment: { label: "One" }, settings: { chatWorkspaces: [] } }]]),
  );
  expect(activeFilter(deleted)).toEqual(defaultFilter);
  expect(deleted.saved).toEqual([local.saved![0], merged.saved![2]]);
});
it("labels unsaved filters and returns to Home when the active workspace is removed", () => {
  const one = applyFilter(emptyList, { ...defaultFilter, users: [] }, "Everyone");
  const two = applyFilter(one, { ...defaultFilter, environments: [environmentId] }, "Team");
  const labels = { home: "Home", custom: "Custom" };
  expect(workspaceLabel(two, labels)).toBe("Team");
  const custom = applyFilter(two, { ...defaultFilter, projects: ["other"] });
  expect(workspaceLabel(custom, labels)).toBe("Custom");
  expect(custom.saved).toEqual(two.saved);
  const next = removeWorkspace(two, 1);
  expect(workspaceLabel(next, labels)).toBe("Home");
  expect(activeFilter(next)).toEqual(defaultFilter);
  expect(next.saved).toEqual(one.saved);
});

describe("unread state of a thread that follows someone else's", () => {
  const activityAtom = createFollowedActivityAtom(
    () => Atom.make(state),
    () => Atom.make(graph),
  );
  const mark = AtomRegistry.make().get(activityAtom(environmentId));
  const isUnread = (alices: Partial<OrchestrationV2ThreadShell>) => {
    const [hers, his] = present(mark([shell(root, alices), shell(bobs)]));
    expect(hasUnseenCompletion(hers!)).toBe(false);
    return hasUnseenCompletion(his!);
  };

  it("turns unread when someone else writes or their agent finishes, and not for a stopped one", () => {
    expect(isUnread({})).toBe(false);
    expect(isUnread({ lastVisitedAt: at(9), latestRunCompletedAt: at(4) })).toBe(true);
    expect(isUnread({ latestUserAuthoredMessageAt: at(4) })).toBe(true);
    expect(isUnread({ status: "running", latestRunCompletedAt: null })).toBe(false);
    expect(
      isUnread({ lastVisitedAt: at(9), status: "interrupted", latestRunCompletedAt: at(4) }),
    ).toBe(false);
  });

  it("keeps a row's identity until others say something new", () => {
    const [hers, his] = [shell(root), shell(bobs)];
    const first = mark([hers, his]);
    expect(mark([{ ...hers, title: "Renamed" }, his])[1]).toBe(first[1]);
    expect(mark([{ ...hers, latestRunCompletedAt: at(5) }, his])[1]).not.toBe(first[1]);
  });

  it("leaves out what this person's own followed threads did", () => {
    const [, his] = mark([shell(bobs, { latestRunCompletedAt: at(9) }), shell(other)]);
    expect(hasUnseenCompletion(present([his!])[0]!)).toBe(false);
  });
});

it("adds and removes follows as they come", () => {
  const without = applyThreadFollowsEvent(graph, {
    type: "unfollowed",
    follow: follow(bobs, root),
  });
  expect([sourcesOf(without, bobs), followersOf(without, root)]).toEqual([[], []]);
  expect(sourcesOf(without, root)).toEqual([bobs]);
  const again = applyThreadFollowsEvent(without, { type: "followed", follow: follow(bobs, root) });
  expect(applyThreadFollowsEvent(again, { type: "followed", follow: follow(bobs, root) })).toEqual(
    again,
  );
  expect(followersOf(again, root)).toEqual([bobs]);
});

it("finds this person's thread beside someone else's while both follow each other in one checkout", () => {
  const find = (worktreePath: string | null) => (id: ThreadId) => ({ ...place, id, worktreePath });
  const place = { projectId: v2ThreadShell.projectId, worktreePath: "/work/plan" };
  expect(joinedThreadOf(state, graph, { ...place, id: root }, find("/work/plan"))).toBe(bobs);
  expect(joinedThreadOf(state, graph, { ...place, id: root }, find(null))).toBeNull();
  expect(joinedThreadOf(state, graph, { ...place, id: bobs }, find("/work/plan"))).toBeNull();

  const joined = (...follows: ReadonlyArray<ReturnType<typeof follow>>) =>
    joinedThreadOf(
      state,
      applyThreadFollowsEvent(null, { type: "snapshot", follows }),
      { ...place, worktreePath: null, id: root },
      find(null),
    );
  expect(joined(follow(other, root))).toBeNull();
  expect(joined(follow(root, other))).toBeNull();
  expect(joined(follow(other, root), follow(bobs, root), follow(root, bobs))).toBe(bobs);
});

it("remembers whose threads are whose, and nothing that needs a connection", () => {
  const remembered = rememberMultiplayer(state);
  expect(remembered).not.toContain("Be kind.");
  const recalled = recallMultiplayer(remembered)!;
  expect(recalled.threads).toEqual(state.threads);
  expect(recalled.people).toMatchObject({ me: bob, canManage: false });
  expect(recallMultiplayer("{}")).toBeNull();
  expect(recallMultiplayer(null)).toBeNull();
});

it("says that someone else settled their thread, unless they never wrote in it", () => {
  const alice = { id: OWNER_MEMBER_ID, name: "Alice" };
  const written: typeof v2Projection = {
    ...v2Projection,
    messages: [
      {
        id: MessageId.make("hello"),
        threadId: v2Projection.thread.id,
        runId: null,
        nodeId: null,
        createdBy: "user",
        creationSource: "web",
        role: "user",
        text: "Hello",
        attachments: [],
        streaming: false,
        createdAt: at(1),
        updatedAt: at(1),
      },
    ],
  };
  const settle = (projection: typeof v2Projection, member: typeof alice | null = alice) =>
    sharedTimelineEntries(
      environmentId,
      {
        ...projection,
        thread: { ...projection.thread, settledOverride: "settled", settledAt: at(7) },
      },
      member,
    ).filter(({ activity }) => activity.type === "settled");
  expect(settle(written)).toMatchObject([
    { createdAt: "2026-01-01T10:07:00.000Z", author: "person", text: "" },
  ]);
  expect(settle(v2Projection)).toEqual([]);
  expect(settle(written, null)).toEqual([]);
  expect(
    sharedTimelineEntries(environmentId, written, alice).some(
      ({ activity }) => activity.type === "settled",
    ),
  ).toBe(false);
});

describe("follows across environments", () => {
  const laptop = EnvironmentId.make("laptop");
  const mine = ThreadId.make("mine");
  const budget = {
    threadId: mine,
    limits: { tokens: 50_000, turns: 20, quietSeconds: 120 },
    usedTokens: 0,
    usedTurns: 20,
    paused: { until: "2026-01-02T10:00:00.000Z" },
  };
  const laptops = applyThreadFollowsEvent(null, {
    type: "states",
    follows: [
      { threadId: mine, sourceThreadId: root, act: true, status: "active" },
      {
        threadId: mine,
        sourceThreadId: root,
        sourceEnvironmentId: environmentId,
        act: true,
        status: "waiting",
        title: "Plan",
        environment: "Team",
      },
    ],
    budgets: [budget],
  })!;
  const graphs = new Map([
    [laptop, laptops],
    [environmentId, graph],
  ]);

  it("keeps a thread of the same id in another environment apart", () => {
    expect(sourcesOf(laptops, mine)).toEqual([root]);
    expect(
      followRows({ environmentId: laptop, threadId: mine }, graphs).follows.map(
        ({ other }) => other,
      ),
    ).toEqual([
      { environmentId: laptop, threadId: root },
      { environmentId, threadId: root },
    ]);
    const { followedBy } = followRows({ environmentId, threadId: root }, graphs);
    expect(followedBy.map(({ other }) => other)).toEqual([
      { environmentId: laptop, threadId: mine },
      { environmentId, threadId: bobs },
    ]);
    expect(laptops.budgets.get(mine)).toEqual(budget);
  });

  it("marks both ends across environments and removes the last incoming indicator", () => {
    const registry = AtomRegistry.make();
    const graphAtom = Atom.make(laptops);
    const reach = createFollowReachAtoms({
      graphAtom: () => graphAtom,
      connectedEnvironmentIdsAtom: Atom.make([laptop]),
      linksAtom: () => Atom.make([]),
    });
    const source = reach.hasConnectionsAtom({ environmentId, threadId: root });
    const local = reach.hasConnectionsAtom({ environmentId: laptop, threadId: root });
    expect(registry.get(local)).toBe(true);
    const follow = { ...laptops.follows[1]!, status: "unreachable" as const };
    const updated = applyThreadFollowsEvent(laptops, { type: "updated", follow })!;
    registry.set(graphAtom, updated);
    expect(registry.get(source)).toBe(true);
    expect(registry.get(reach.hasConnectionsAtom({ environmentId: laptop, threadId: mine }))).toBe(
      true,
    );
    registry.set(graphAtom, applyThreadFollowsEvent(updated, { type: "unfollowed", follow })!);
    expect(registry.get(source)).toBe(false);
    expect(registry.get(local)).toBe(true);
    registry.dispose();
  });

  it("shows mutual follows once without merging namesakes on other hosts", () => {
    const rows = followRows({ environmentId: laptop, threadId: mine }, graphs);
    const first = rows.follows[0]!;
    expect(groupConnections({ ...rows, followedBy: [first] })).toEqual({
      joined: [first],
      follows: rows.follows.slice(1),
      followedBy: [],
    });
  });

  it("keeps direct peer links beyond the outer limit and counts each remote thread once per neighbor", () => {
    const edge = (
      threadId: ThreadId,
      sourceThreadId: ThreadId,
      sourceEnvironmentId?: EnvironmentId,
    ) => ({
      threadId,
      sourceThreadId,
      act: false,
      status: "active" as const,
      ...(sourceEnvironmentId ? { sourceEnvironmentId } : {}),
    });
    const local = applyThreadFollowsEvent(null, {
      type: "graph",
      follows: [
        edge(mine, root),
        edge(mine, bobs),
        edge(root, root, environmentId),
        ...Array.from({ length: 6 }, (_, i) => edge(root, ThreadId.make(`outer${i}`))),
        edge(root, bobs),
        edge(bobs, root),
        edge(bobs, ThreadId.make("extra")),
        { ...edge(bobs, ThreadId.make("deleted")), status: "deleted" as const },
      ],
    })!;
    const remote = applyThreadFollowsEvent(null, {
      type: "graph",
      follows: [edge(root, root, laptop)],
    })!;
    const registry = AtomRegistry.make();
    const reach = createFollowReachAtoms({
      connectedEnvironmentIdsAtom: Atom.make([laptop, environmentId]),
      graphAtom: (id) => Atom.make(id === laptop ? local : remote),
      linksAtom: () => Atom.make([]),
    });
    const ref = { environmentId: laptop, threadId: mine };
    const rows = registry.get(reach.rowsAtom(ref))!;
    const nearby = registry.get(reach.neighborhoodAtom(ref));
    for (const compact of [false, true]) {
      const { bridges, satellites } = connectionLayout(groupConnections(rows), compact, nearby);
      expect(bridges).toMatchObject([{ kind: "joined" }]);
      expect(satellites).toHaveLength(6);
      expect(satellites[0]).toMatchObject({ ref: { environmentId, threadId: root } });
      expect(satellites[0]?.arrows).toHaveLength(2);
      expect(satellites.at(-1)?.ref.threadId).toEqual(ThreadId.make("extra"));
    }
    registry.dispose();
  });

  it("keeps connection targets separate from the current thread and each other as the graph grows", () => {
    const row = followRows({ environmentId: laptop, threadId: mine }, graphs).follows[0]!;
    for (const compact of [true, false]) {
      for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 9, 14]) {
        const follows = Array.from({ length: count }, (_, i) => ({
          ...row,
          other: { environmentId, threadId: ThreadId.make(`peer-${i}`) },
        }));
        const graph = connectionLayout({ joined: [], followedBy: [], follows }, compact);
        const targets = [{ x: graph.centerX, y: graph.centerY }, ...graph.nodes];
        expect(graph.nodes).toHaveLength(count);
        for (const [i, { x, y }] of targets.entries()) {
          expect(Math.min(x, graph.width - x)).toBeGreaterThanOrEqual(graph.nodeWidth / 2);
          expect(Math.min(y, graph.height - y)).toBeGreaterThanOrEqual(34);
          expect(
            targets
              .slice(0, i)
              .some(
                (other) => Math.abs(other.x - x) < graph.nodeWidth && Math.abs(other.y - y) < 68,
              ),
          ).toBe(false);
        }
      }
    }
  });

  it("applies a linked status change and removal without disturbing a local thread of the same id", () => {
    const initial = applyThreadFollowsEvent(null, { type: "graph", follows: laptops.follows })!;
    const follow = { ...initial.follows[1]!, status: "active" as const };
    const updated = applyThreadFollowsEvent(initial, { type: "updated", follow })!;
    expect(updated.follows).toEqual([initial.follows[0], follow]);
    const removed = applyThreadFollowsEvent(updated, { type: "unfollowed", follow })!;
    expect(removed.follows).toEqual([initial.follows[0]]);
    expect(sourcesOf(removed, mine)).toEqual([root]);
    expect(followersOf(removed, root)).toEqual([mine]);
    expect(removed.separateBudgets).toBe(true);
    expect(applyThreadFollowsEvent(removed, { type: "graph", follows: [] })?.follows).toEqual([]);
  });

  it("reaches along links only, and only from a server whose follows can", () => {
    const reach = (from: EnvironmentId, direction: "follows" | "followed") =>
      followEnvironments({ environmentId: from, threadId: root }, direction, {
        connected: [laptop, environmentId],
        graphOf: (id) => graphs.get(id) ?? null,
        linksOf: () => [laptop, environmentId],
      });
    expect(reach(laptop, "follows")).toEqual([laptop, environmentId]);
    expect(reach(laptop, "followed")).toEqual([laptop]);
    expect(reach(environmentId, "follows")).toEqual([environmentId]);
    expect(reach(environmentId, "followed")).toEqual([environmentId, laptop]);
  });

  it("needs accepting where other people write and only this person reads", () => {
    expect(followNeedsAcceptance(state, null)).toBe(true);
    expect(followNeedsAcceptance(state, state)).toBe(false);
    expect(followNeedsAcceptance(null, null)).toBe(false);
  });

  it("is paused until there is room again", () => {
    const until = Date.parse(budget.paused.until);
    expect(followPause(budget, until - 1)).toEqual(budget.paused);
    expect(followPause(budget, until)).toBeUndefined();
    expect(followPause({ ...budget, paused: { until: null } }, until)).toEqual({ until: null });
    expect(followPause(null, until)).toBeUndefined();
  });
});

it("distinguishes the watched original from a member’s own joined thread even when both are watched", () => {
  const byline = (id: ThreadId) =>
    threadByline(otherMemberOf(state, id), false, "watching", "Read only");
  expect(byline(root)).toEqual({ readOnly: true, watching: true, prefix: "@Alice · " });
  expect(byline(bobs)).toEqual({ readOnly: false, watching: false, prefix: "" });
  expect(threadByline(null, true, "unread", "Read only")).toEqual({
    readOnly: true,
    watching: true,
    prefix: "● Read only · ",
  });
});

it("scopes a member profile to that commons, both follow directions and my verified shares", () => {
  const registry = AtomRegistry.make();
  const second = EnvironmentId.make("second");
  const invitation = {
    kind: "invited" as const,
    threadId: bobs,
    memberId: OWNER_MEMBER_ID,
    name: "Alice",
    threadTitle: "Plan",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: null,
    opened: true,
  };
  const getProfile = createMemberProfile({
    connectedEnvironmentIdsAtom: Atom.make([environmentId, second]),
    stateAtom: () => Atom.make(state),
    graphAtom: () => Atom.make(graph),
    shellAtom: (ref) => Atom.make(presentThreadShell(ref.environmentId, shell(ref.threadId))),
    watches: Atom.make(
      [environmentId, second].map((id) => ({
        ref: { environmentId: id, threadId: root },
        thread: presentThreadShell(id, shell(root)),
      })),
    ),
    accessAtom: () =>
      Atom.make({
        type: "access" as const,
        canInvite: true,
        canShare: true,
        contacts: [],
        entries: [
          { ...invitation, id: "mine" },
          { ...invitation, id: "other", threadId: root },
          { ...invitation, id: "anonymous", kind: "link" as const },
          { ...invitation, id: "same-name", memberId: MemberId.make("different") },
        ],
      }),
  });
  const person = registry.get(getProfile({ environmentId, memberId: OWNER_MEMBER_ID }));
  expect(person?.watching.map((w) => w.ref)).toEqual([{ environmentId, threadId: root }]);
  expect(person?.links.map((l) => l.ref)).toEqual([
    { environmentId, threadId: bobs },
    { environmentId, threadId: root },
  ]);
  expect(person?.shared.map((e) => e.key)).toEqual(["mine"]);
  expect(registry.get(getProfile({ environmentId, memberId: bob }))).toBeNull();
  registry.dispose();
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
