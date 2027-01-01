import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Member } from "@t3tools/contracts/multiplayer";
import {
  spokeAt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  ThreadFollow,
  ThreadFollowBudget,
  ThreadFollowsEvent,
  ThreadFollowState,
} from "@t3tools/contracts/threadFollows";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { memberThreadOf, type MultiplayerState, otherMemberOf } from "./multiplayer.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentThreadState } from "./threadState.ts";

type ThreadLinks = ReadonlyMap<ThreadId, ReadonlyArray<ThreadId>>;

/** Which threads follow which, as one environment's server tells it. */
export interface FollowGraph {
  /** Between threads of this environment, from both ends. */
  readonly sources: ThreadLinks;
  readonly followers: ThreadLinks;
  /** Every follow of its threads, also of threads in linked environments. */
  readonly follows: ReadonlyArray<ThreadFollowState>;
  /** Only older servers include budgets in the graph. */
  readonly budgets: ReadonlyMap<ThreadId, ThreadFollowBudget>;
  readonly separateBudgets: boolean;
  /** Whether its follows can start turns and reach into linked environments. */
  readonly acts: boolean;
}

const graphOf = (
  follows: ReadonlyArray<ThreadFollowState>,
  budgets?: ReadonlyArray<ThreadFollowBudget>,
  separateBudgets = false,
): FollowGraph => {
  const sources = new Map<ThreadId, ThreadId[]>();
  const followers = new Map<ThreadId, ThreadId[]>();
  const add = (links: Map<ThreadId, ThreadId[]>, from: ThreadId, to: ThreadId) => {
    const known = links.get(from);
    if (known === undefined) links.set(from, [to]);
    else known.push(to);
  };
  for (const { threadId, sourceThreadId, sourceEnvironmentId } of follows) {
    if (sourceEnvironmentId !== undefined) continue;
    add(sources, threadId, sourceThreadId);
    add(followers, sourceThreadId, threadId);
  }
  return {
    sources,
    followers,
    follows,
    budgets: new Map(budgets?.map((budget) => [budget.threadId, budget])),
    acts: separateBudgets || budgets !== undefined,
    separateBudgets,
  };
};

/** A follow on a server whose follows only tell. */
const telling = (follow: ThreadFollow): ThreadFollowState => ({
  ...follow,
  act: false,
  status: "active",
});
const sameFollow = (left: ThreadFollow, right: ThreadFollow) =>
  left.threadId === right.threadId &&
  left.sourceThreadId === right.sourceThreadId &&
  left.sourceEnvironmentId === right.sourceEnvironmentId;

export function applyThreadFollowsEvent(
  graph: FollowGraph | null,
  event: ThreadFollowsEvent,
): FollowGraph | null {
  if (event.type === "graph") return graphOf(event.follows, undefined, true);
  if (event.type === "states") return graphOf(event.follows, event.budgets);
  if (event.type === "snapshot") return graphOf(event.follows.map(telling));
  if (event.type === "budget" || event.type === "pause" || graph === null) return graph;
  const index = graph.follows.findIndex((f) => sameFollow(f, event.follow));
  if (event.type === "unfollowed" && index === -1) return graph;
  const next =
    event.type === "updated"
      ? event.follow
      : event.type === "followed"
        ? telling(event.follow)
        : null;
  const follows = [...graph.follows];
  if (next === null) follows.splice(index, 1);
  else if (index === -1) follows.push(next);
  else follows[index] = next;
  const { threadId, sourceThreadId, sourceEnvironmentId } = event.follow;
  if (sourceEnvironmentId !== undefined || (next !== null && index !== -1))
    return { ...graph, follows };
  const change = (links: ThreadLinks, from: ThreadId, to: ThreadId) => {
    const ids = links.get(from) ?? [];
    const changed = new Map(links);
    if (next !== null) changed.set(from, [...ids, to]);
    else if (ids.length === 1) changed.delete(from);
    else
      changed.set(
        from,
        ids.filter((id) => id !== to),
      );
    return changed;
  };
  return {
    ...graph,
    follows,
    sources: change(graph.sources, threadId, sourceThreadId),
    followers: change(graph.followers, sourceThreadId, threadId),
  };
}

const NO_THREADS: ReadonlyArray<ThreadId> = [];
export const sourcesOf = (graph: FollowGraph | null, threadId: ThreadId) =>
  graph?.sources.get(threadId) ?? NO_THREADS;
export const followersOf = (graph: FollowGraph | null, threadId: ThreadId) =>
  graph?.followers.get(threadId) ?? NO_THREADS;

/** A follow as a list at either end shows it. */
export interface FollowRow {
  /** The environment the following thread is in, whose server keeps the follow. */
  readonly environmentId: EnvironmentId;
  readonly follow: ThreadFollowState;
  /** The thread at the other end. */
  readonly other: ScopedThreadRef;
  /** What its server last heard it called, for one this app may not have. */
  readonly title: string | undefined;
  readonly environment: string | undefined;
}

export interface ThreadFollowRows {
  readonly follows: ReadonlyArray<FollowRow>;
  readonly followedBy: ReadonlyArray<FollowRow>;
}

/** What a thread follows and what follows it, in every environment this app is connected to. */
export function followRows(
  ref: ScopedThreadRef,
  graphs: ReadonlyMap<EnvironmentId, FollowGraph>,
): ThreadFollowRows {
  const own = graphs.get(ref.environmentId);
  const followedBy: FollowRow[] = [];
  for (const [environmentId, graph] of graphs) {
    for (const follow of graph.follows) {
      if (
        follow.sourceThreadId === ref.threadId &&
        (follow.sourceEnvironmentId ?? environmentId) === ref.environmentId
      ) {
        followedBy.push({
          environmentId,
          follow,
          other: { environmentId, threadId: follow.threadId },
          title: undefined,
          environment: undefined,
        });
      }
    }
  }
  return {
    follows: (own?.follows ?? [])
      .filter(({ threadId }) => threadId === ref.threadId)
      .map((follow) => ({
        environmentId: ref.environmentId,
        follow,
        other: {
          environmentId: follow.sourceEnvironmentId ?? ref.environmentId,
          threadId: follow.sourceThreadId,
        },
        title: follow.title,
        environment: follow.environment,
      })),
    followedBy,
  };
}

/** Keep each mutual connection in one place. Pending requests still need their own controls. */
export function groupConnections(rows: ThreadFollowRows) {
  const current = (row: FollowRow) =>
    row.follow.status === "active" || row.follow.status === "unreachable";
  const incoming = new Set(rows.followedBy.filter(current).map((row) => threadKey(row.other)));
  const joined = rows.follows.filter((row) => current(row) && incoming.has(threadKey(row.other)));
  const mutual = new Set(joined.map((row) => threadKey(row.other)));
  return {
    joined,
    follows: rows.follows.filter((row) => !mutual.has(threadKey(row.other))),
    followedBy: rows.followedBy.filter((row) => !mutual.has(threadKey(row.other))),
  };
}

export type ConnectionKind = keyof ReturnType<typeof groupConnections>;

type Neighborhood = ReadonlyMap<string, ReadonlyMap<string, ConnectionKind>>;

/** Inspect only edges touching a direct neighbor. The limit applies to distinct outer
 * threads, never to links within the first ring or the reverse side of a mutual follow. */
function neighborhood(
  ref: ScopedThreadRef,
  rows: ThreadFollowRows,
  graphs: ReadonlyMap<EnvironmentId, FollowGraph>,
): Neighborhood {
  const center = threadKey(ref);
  const peers = new Map<string, Map<string, ConnectionKind>>();
  for (const row of [...rows.follows, ...rows.followedBy])
    peers.set(threadKey(row.other), new Map());
  const add = (from: string, to: string, kind: ConnectionKind) => {
    const edges = peers.get(from);
    if (!edges || to === center || from === to) return;
    const previous = edges.get(to);
    edges.set(to, previous && previous !== kind ? "joined" : kind);
  };
  for (const [environmentId, graph] of graphs) {
    for (const follow of graph.follows) {
      if (follow.status !== "active" && follow.status !== "unreachable") continue;
      const a = threadKey({ environmentId, threadId: follow.threadId });
      const b = threadKey({
        environmentId: follow.sourceEnvironmentId ?? environmentId,
        threadId: follow.sourceThreadId,
      });
      add(a, b, "follows");
      add(b, a, "followedBy");
    }
  }
  return peers;
}

function arrowTransforms(kind: ConnectionKind, x: number, y: number, angle: number) {
  return (kind === "joined" ? [0, 180] : [kind === "follows" ? 0 : 180]).map(
    (turn) =>
      `translate(${x} ${y}) rotate(${angle + turn}) translate(${kind === "joined" ? 5 : 0} 0)`,
  );
}

function outerConnections(
  nodes: readonly { x: number; y: number; row: FollowRow }[],
  nearby: Neighborhood,
  centerX: number,
  centerY: number,
) {
  const byKey = new Map(nodes.map((node) => [threadKey(node.row.other), node]));
  const bridges: { key: string; kind: ConnectionKind; path: string; arrows: string[] }[] = [];
  const satellites: {
    key: string;
    ref: ScopedThreadRef;
    x: number;
    y: number;
    path: string;
    arrows: string[];
  }[] = [];
  for (const [key, node] of byKey) {
    const { x, y } = node;
    const outer = [];
    for (const [target, kind] of nearby.get(key) ?? []) {
      const peer = byKey.get(target);
      if (!peer) {
        if (outer.length < 5) outer.push({ target, kind });
        continue;
      }
      if (key >= target) continue;
      // Bend sibling edges around the focal card. The tangent halfway along a quadratic
      // is parallel to the chord, including for reciprocal arrows.
      const dx = peer.x - x,
        dy = peer.y - y;
      const mx = x + dx / 2,
        my = y + dy / 2;
      const vertical = Math.abs(dx) < Math.abs(dy);
      // Keep opposite diagonals on different sides and stay inside a phone viewport.
      const side = Math.sign(mx - centerX) || (dx * dy < 0 ? -1 : 1);
      const ax = vertical ? mx + side * (Math.abs(mx - centerX) < 80 ? 98 : 36) : mx;
      const ay = vertical
        ? my
        : my + (my < centerY ? -1 : 1) * (Math.abs(my - centerY) < 36 ? 62 : 20);
      bridges.push({
        key: JSON.stringify([key, target]),
        kind,
        path: `M${x} ${y}Q${2 * ax - mx} ${2 * ay - my} ${peer.x} ${peer.y}`,
        arrows: arrowTransforms(kind, ax, ay, (Math.atan2(dy, dx) * 180) / Math.PI),
      });
    }
    outer.forEach(({ target, kind }, i) => {
      const dx = (i - (outer.length - 1) / 2) * 27;
      const dy = (y < centerY ? -1 : 1) * (60 - Math.abs(dx) * 0.13);
      satellites.push({
        key: JSON.stringify([key, target]),
        ref: parseThreadKey(target),
        x: x + dx,
        y: y + dy,
        path: `M${x} ${y}l${dx} ${dy}`,
        arrows: arrowTransforms(
          kind,
          x + dx * 0.73,
          y + dy * 0.73,
          (Math.atan2(dy, dx) * 180) / Math.PI,
        ),
      });
    });
  }
  return { bridges, satellites };
}

/** Positions in a shared SVG view box. Native and web place real thread links over the edges. */
export function connectionLayout(
  groups: ReturnType<typeof groupConnections>,
  compact: boolean,
  nearby: Neighborhood = new Map(),
) {
  const width = compact ? 340 : 620;
  const nodeWidth = compact ? 140 : 166;
  const centerX = width / 2;
  const peers = (["joined", "followedBy", "follows"] as const).flatMap((kind) =>
    groups[kind].map((row) => ({ kind, row })),
  );
  const count = peers.length;
  const vertical = compact && count > 1;
  const top = !vertical && count >= 3 && count <= 6 && count % 2 === 1;
  const sideCount = Math.ceil((count - Number(top)) / 2);
  const bands = Math.max(2, Math.ceil(count / 2));
  const height = vertical ? 152 + bands * 108 : Math.max(top ? 354 : 214, sideCount * 108 + 50);
  const centerY = vertical ? 76 + Math.ceil(bands / 2) * 108 : height / 2;
  const nodes = peers.map(({ row, kind }, index) => {
    let x: number;
    let y: number;
    let bend = "";
    let startX = centerX;
    if (vertical) {
      // Route additional rows down the central aisle, clear of the nearer labels.
      const above = index % 4 < 2;
      const solo = index % 2 === 0 && index === count - 1;
      x = solo && index < 4 ? centerX : index % 2 === 0 ? 80 : width - 80;
      y = centerY + (above ? -1 : 1) * (105 + Math.floor(index / 4) * 108);
      if (index >= 4) bend = `V${y}`;
      if (count === 2) {
        x = centerX;
        y = centerY + (index === 0 ? -105 : 105);
      }
    } else if (top && index === 0) {
      x = centerX;
      y = 76;
    } else {
      const i = index - Number(top);
      const left = i % 2 === 0;
      const rows = left ? sideCount : Math.floor((count - Number(top)) / 2);
      x = left ? nodeWidth / 2 + 7 : width - nodeWidth / 2 - 7;
      y = centerY + (Math.floor(i / 2) - (rows - 1) / 2) * 108 + (top ? 54 : 0);
      if (count > 6) {
        startX = centerX + (left ? -100 : 100);
        bend = `H${startX}V${y}`;
      }
    }
    const originX = count === 1 ? width - x : centerX;
    const startY = bend ? y : centerY;
    if (count === 1) startX = originX;
    const arrowX = bend
      ? (startX + x + (Math.sign(startX - x) * nodeWidth) / 2) / 2
      : (originX + x) / 2;
    const angle = (Math.atan2(y - startY, x - startX) * 180) / Math.PI;
    const arrows = arrowTransforms(kind, arrowX, (startY + y) / 2, angle);
    return {
      row,
      kind,
      key: `${kind}:${threadKey(row.other)}`,
      x,
      y,
      arrows,
      path: `M${originX} ${centerY}${bend}L${x} ${y}`,
    };
  });
  return {
    width,
    height,
    nodeWidth,
    centerX: count === 1 ? width - nodeWidth / 2 - 7 : centerX,
    centerY,
    nodes,
    ...outerConnections(nodes, nearby, centerX, centerY),
  };
}

/** Until when the budget holds automatic turns back: null for as long as it stays as it is. */
export const followPause = (
  budget: { readonly paused?: ThreadFollowBudget["paused"] } | null,
  now: number,
): { readonly until: string | null } | undefined => {
  const paused = budget?.paused;
  if (paused === undefined) return undefined;
  return paused.until !== null && Date.parse(paused.until) <= now ? undefined : paused;
};

export type FollowDirection = "follows" | "followed";

/**
 * Where the other end of a new follow can be: this environment, and those the following one links
 * to, as a follow uses that link. Empty when this app knows none that can.
 */
export function followEnvironments(
  { environmentId }: ScopedThreadRef,
  direction: FollowDirection,
  input: {
    readonly connected: ReadonlyArray<EnvironmentId>;
    readonly graphOf: (environmentId: EnvironmentId) => FollowGraph | null;
    readonly linksOf: (environmentId: EnvironmentId) => ReadonlyArray<EnvironmentId>;
  },
): ReadonlyArray<EnvironmentId> {
  const own = input.graphOf(environmentId);
  const elsewhere = input.connected.filter((id) => {
    if (id === environmentId) return false;
    const [follower, source] = direction === "follows" ? [environmentId, id] : [id, environmentId];
    return input.graphOf(follower)?.acts === true && input.linksOf(follower).includes(source);
  });
  return own === null ? elsewhere : [environmentId, ...elsewhere];
}

/**
 * Whether the user must accept a follow first: other people write in the source's environment, or
 * `invited` the user to it, and the agent that reads them works somewhere that is only the user's. The server decides; an app
 * that cannot tell yet shows the follow as waiting.
 */
export const followNeedsAcceptance = (
  source: MultiplayerState | null,
  follower: MultiplayerState | null,
  invited = false,
) => (invited || source?.people.shared === true) && follower?.people.shared !== true;

/** Whether the user must first accept that news of a follow they have starts work by itself. */
export const actingNeedsAcceptance = ({ act, othersWrite }: ThreadFollowState) =>
  othersWrite === true && !act;

/** Whether news of a follow may start work now, so that the thread's budget counts. */
export const startsWork = ({ act, status }: ThreadFollowState) =>
  act && (status === "active" || status === "unreachable");

type JoinableThread = Pick<EnvironmentThreadShell, "id" | "projectId" | "worktreePath">;

/**
 * This person's thread beside someone else's: the two follow each other from one checkout, however
 * that came about. Join opens it again.
 */
export function joinedThreadOf(
  state: MultiplayerState | null,
  graph: FollowGraph | null,
  source: JoinableThread,
  find: (threadId: ThreadId) => JoinableThread | null | undefined,
): ThreadId | null {
  if (state === null || otherMemberOf(state, source.id) === undefined) return null;
  const followed = sourcesOf(graph, source.id);
  const own = followersOf(graph, source.id).find((threadId) => {
    if (!followed.includes(threadId)) return false;
    if (memberThreadOf(state, threadId).memberId !== state.people.me) return false;
    const thread = find(threadId);
    return (
      thread != null &&
      thread.projectId === source.projectId &&
      thread.worktreePath === source.worktreePath
    );
  });
  return own ?? null;
}

export function createJoinedThreadAtom(input: {
  readonly multiplayerAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  readonly graphAtom: (environmentId: EnvironmentId) => Atom.Atom<FollowGraph | null>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<JoinableThread | null>;
}) {
  const family = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get) => {
      const find = (id: ThreadId) => get(input.threadShellAtom({ environmentId, threadId: id }));
      const source = find(threadId);
      return source === null
        ? null
        : joinedThreadOf(
            get(input.multiplayerAtom(environmentId)),
            get(input.graphAtom(environmentId)),
            source,
            find,
          );
    }).pipe(Atom.withLabel(`environment-joined-thread:${key}`));
  });
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

type ThreadShells = ReadonlyArray<OrchestrationV2ThreadShell>;

const later = <A extends { readonly epochMilliseconds: number }>(
  left: A | null | undefined,
  right: A | null | undefined,
): A | undefined =>
  left == null || (right != null && right.epochMilliseconds > left.epochMilliseconds)
    ? (right ?? undefined)
    : left;

const unmarked = (threads: ThreadShells) => threads;

/**
 * Marks each of this person's threads with when someone else's it follows last had news, so the
 * unread state every list already has covers that too. Their own followed threads have rows.
 */
export function createFollowedActivityAtom(
  stateAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>,
  graphAtom: (environmentId: EnvironmentId) => Atom.Atom<FollowGraph | null>,
) {
  const copies = new WeakMap<
    OrchestrationV2ThreadShell,
    OrchestrationV2ThreadShell & { readonly followedActivityAt: DateTime.Utc }
  >();
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const state = get(stateAtom(environmentId));
      const others = new Map<ThreadId, ReadonlyArray<ThreadId>>();
      if (state !== null) {
        for (const [threadId, sources] of get(graphAtom(environmentId))?.sources ?? []) {
          if (memberThreadOf(state, threadId).memberId !== state.people.me) continue;
          const theirs = sources.filter((id) => otherMemberOf(state, id) !== undefined);
          if (theirs.length > 0) others.set(threadId, theirs);
        }
      }
      if (others.size === 0) return unmarked;
      return (threads: ThreadShells): ThreadShells => {
        const byId = new Map(threads.map((thread) => [thread.id, thread]));
        return threads.map((thread) => {
          const activityAt = others.get(thread.id)?.reduce<DateTime.Utc | undefined>((at, id) => {
            const other = byId.get(id);
            return other === undefined ? at : later(at, spokeAt(other));
          }, undefined);
          if (activityAt === undefined) return thread;
          let copy = copies.get(thread);
          if (copy?.followedActivityAt.epochMilliseconds !== activityAt.epochMilliseconds) {
            copies.set(thread, (copy = { ...thread, followedActivityAt: activityAt }));
          }
          return copy;
        });
      };
    }).pipe(Atom.withLabel(`environment-followed-activity:${environmentId}`)),
  );
}

export type SharedActivity =
  | { readonly type: "message" }
  | { readonly type: "queued" }
  | { readonly type: "working"; readonly detail: string | null }
  | { readonly type: "waiting" }
  | { readonly type: "stopped" }
  /** They put their own thread away, which changes nobody else's. */
  | { readonly type: "settled" };

/** One thing that was said in a followed thread, for the timeline of the thread that follows it. */
export interface SharedTimelineEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  /** Whose thread it is, when it is someone else's. */
  readonly member: Pick<Member, "id" | "name"> | null;
  readonly author: "person" | "agent";
  readonly text: string;
  readonly attachments: number;
  readonly activity: SharedActivity;
  /** The run anyone may stop, while it works or waits. */
  readonly activeRunId: RunId | null;
}

/** What an agent does right now, in the words its own thread uses for the row. */
const describeStep = (item: OrchestrationV2TurnItem | undefined): string | null => {
  if (item === undefined) return null;
  switch (item.type) {
    case "command_execution":
      return item.input ?? null;
    case "file_change":
      return item.title ?? null;
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return null;
    default:
      return "title" in item && typeof item.title === "string" ? item.title : null;
  }
};

/**
 * What a followed thread adds to a follower's timeline: each request a person made and the last
 * thing its agent said about it. The steps in between stay in the thread, which Inspect opens.
 */
export function sharedTimelineEntries(
  environmentId: EnvironmentId,
  projection: OrchestrationV2ThreadProjection,
  member: Pick<Member, "id" | "name"> | null,
): ReadonlyArray<SharedTimelineEntry> {
  const { id: threadId, title } = projection.thread;
  const entries: SharedTimelineEntry[] = [];
  for (const message of projection.messages) {
    if (message.role !== "user" || message.createdBy !== "user") continue;
    entries.push({
      id: `shared:${message.id}`,
      createdAt: DateTime.formatIso(message.createdAt),
      environmentId,
      threadId,
      title,
      member,
      author: "person",
      text: message.text,
      attachments: message.attachments.length,
      activity: { type: "message" },
      activeRunId: null,
    });
  }
  for (const run of projection.runs) {
    if (run.status === "queued") {
      entries.push({
        id: `shared-run:${run.id}`,
        createdAt: DateTime.formatIso(run.requestedAt),
        environmentId,
        threadId,
        title,
        member,
        author: "agent",
        text: "",
        attachments: 0,
        activity: { type: "queued" },
        activeRunId: null,
      });
      continue;
    }
    const active = run.completedAt === null;
    const reply = projection.messages.findLast(
      (message) => message.role === "assistant" && message.runId === run.id && message.text !== "",
    );
    if (!active && reply === undefined && run.status === "completed") continue;
    const waiting =
      active && projection.runtimeRequests.some((request) => request.status === "pending");
    const step = active
      ? projection.turnItems.findLast(
          (item) => item.runId === run.id && item.type !== "user_message",
        )
      : undefined;
    entries.push({
      id: `shared-run:${run.id}`,
      // A running agent stays at the end; once done it stands where its own thread has the reply.
      createdAt: active
        ? "9999"
        : DateTime.formatIso(reply?.createdAt ?? run.completedAt ?? run.requestedAt),
      environmentId,
      threadId,
      title,
      member,
      author: "agent",
      text: reply?.text ?? "",
      attachments: 0,
      activity: waiting
        ? { type: "waiting" }
        : active
          ? { type: "working", detail: describeStep(step) }
          : run.status === "completed"
            ? { type: "message" }
            : { type: "stopped" },
      activeRunId: active ? run.id : null,
    });
  }
  // Your own has a row that says so. An unused one was never anything to be done with.
  if (
    member !== null &&
    projection.thread.settledOverride === "settled" &&
    projection.thread.settledAt !== null &&
    entries.length > 0
  ) {
    entries.push({
      id: `shared-settled:${threadId}`,
      createdAt: DateTime.formatIso(projection.thread.settledAt),
      environmentId,
      threadId,
      title,
      member,
      author: "person",
      text: "",
      attachments: 0,
      activity: { type: "settled" },
      activeRunId: null,
    });
  }
  return entries;
}

const NO_ENTRIES: ReadonlyArray<SharedTimelineEntry> = [];

export function createThreadFollowAtoms<R, ER, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
  input: {
    /** Whether the server answers `threadFollows.*`. */
    readonly isSupportedAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
    readonly threadStateAtom: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
    readonly multiplayerAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  },
) {
  const subscription = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:thread-follows",
    tag: WS_METHODS.threadFollowsSubscribe,
    transform: (events) =>
      events.pipe(
        Stream.scan((): FollowGraph | null => null, applyThreadFollowsEvent),
        Stream.drop(1),
      ),
  });
  /** Null while loading and on a server where threads cannot follow each other. */
  const graphAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      get(input.isSupportedAtom(environmentId))
        ? Option.getOrNull(
            AsyncResult.value(
              get(subscription({ environmentId, input: { states: true, changes: true } })),
            ),
          )
        : null,
    ).pipe(Atom.withLabel(`environment-thread-follows:${environmentId}`)),
  );
  const budgetSubscription = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:thread-follow-budget",
    tag: WS_METHODS.threadFollowsSubscribe,
    idleTtlMs: 0,
  });
  const empty = { budget: null, paused: undefined };
  const noBudget = Atom.make(empty);
  // Only a visible control needs a pause indicator. Lists read the graph alone.
  const budgetFamily = (pauseOnly: boolean) =>
    Atom.family((key: string) => {
      const { environmentId, threadId } = parseThreadKey(key);
      return Atom.make((get) => {
        const graph = get(graphAtom(environmentId));
        if (!graph?.acts) return empty;
        if (!graph.separateBudgets) {
          const budget = graph.budgets.get(threadId) ?? null;
          return { budget, paused: budget?.paused };
        }
        const event = AsyncResult.getOrElse(
          get(budgetSubscription({ environmentId, input: { budget: { threadId, pauseOnly } } })),
          () => null,
        );
        if (event?.type === "budget") return { budget: event.budget, paused: event.budget.paused };
        if (event?.type === "pause") return { budget: null, paused: event.paused ?? undefined };
        return empty;
      }).pipe(Atom.setIdleTTL(0));
    });
  const details = budgetFamily(false);
  const indicator = budgetFamily(true);
  const entriesAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): ReadonlyArray<SharedTimelineEntry> => {
      const detail = AsyncResult.getOrElse(
        get(input.threadStateAtom(environmentId, threadId)),
        () => null,
      );
      const projection = detail === null ? null : Option.getOrNull(detail.data);
      if (projection === null) return NO_ENTRIES;
      const member = otherMemberOf(get(input.multiplayerAtom(environmentId)), threadId);
      return sharedTimelineEntries(environmentId, projection, member ?? null);
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-entries:${key}`));
  });
  const entriesAtom = (ref: ScopedThreadRef) => entriesAtomFamily(threadKey(ref));
  const timelineAtomFamily = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): ReadonlyArray<SharedTimelineEntry> => {
      const follows = get(graphAtom(environmentId))?.follows ?? [];
      // One the app is not connected to, or that its user has not accepted, shows nothing here.
      const entries = follows.flatMap((follow) =>
        follow.threadId === threadId && follow.status !== "waiting"
          ? get(
              entriesAtom({
                environmentId: follow.sourceEnvironmentId ?? environmentId,
                threadId: follow.sourceThreadId,
              }),
            )
          : NO_ENTRIES,
      );
      return entries.length === 0
        ? NO_ENTRIES
        : entries.sort((left, right) =>
            left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
          );
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-followed-timeline:${key}`));
  });

  return {
    graphAtom,
    budgetAtom: (ref: ScopedThreadRef | null, mode: "details" | "indicator") =>
      ref === null ? noBudget : (mode === "details" ? details : indicator)(threadKey(ref)),
    /** What was said in one thread, as its followers show it. */
    entriesAtom,
    /** What was said in every thread this one follows, oldest first. */
    timelineAtom: (ref: ScopedThreadRef) => timelineAtomFamily(threadKey(ref)),
    set: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-follows:set",
      tag: WS_METHODS.threadFollowsSet,
    }),
    setLimits: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-follows:set-limits",
      tag: WS_METHODS.threadFollowsSetLimits,
    }),
  };
}

/** What a thread follows and what follows it, and where a new follow of it can reach. */
export function createFollowReachAtoms(input: {
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly graphAtom: (environmentId: EnvironmentId) => Atom.Atom<FollowGraph | null>;
  /** The environments one links to. */
  readonly linksAtom: (environmentId: EnvironmentId) => Atom.Atom<ReadonlyArray<EnvironmentId>>;
}) {
  // Index both ends once so scrolling the sidebar never scans the graph per row.
  const connected = Atom.make((get) => {
    const keys = new Set<string>();
    for (const environmentId of get(input.connectedEnvironmentIdsAtom)) {
      for (const follow of get(input.graphAtom(environmentId))?.follows ?? []) {
        if (follow.status === "deleted" || follow.status === "unlinked") continue;
        keys.add(threadKey({ environmentId, threadId: follow.threadId }));
        keys.add(
          threadKey({
            environmentId: follow.sourceEnvironmentId ?? environmentId,
            threadId: follow.sourceThreadId,
          }),
        );
      }
    }
    return keys;
  });
  const hasConnections = Atom.family((key: string) => Atom.make((get) => get(connected).has(key)));
  const graphsAtom = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const graphs = new Map<EnvironmentId, FollowGraph>();
      for (const id of new Set([ref.environmentId, ...get(input.connectedEnvironmentIdsAtom)])) {
        const graph = get(input.graphAtom(id));
        if (graph !== null) graphs.set(id, graph);
      }
      return graphs;
    });
  });
  const rowsAtomFamily = Atom.family((key: string) => {
    return Atom.make((get) => {
      const graphs = get(graphsAtom(key));
      return graphs.size === 0 ? null : followRows(parseThreadKey(key), graphs);
    }).pipe(Atom.withLabel(`environment-thread-follow-rows:${key}`));
  });
  const neighborhoodAtom = Atom.family((key: string) =>
    Atom.make((get) => {
      const rows = get(rowsAtomFamily(key));
      return rows
        ? neighborhood(parseThreadKey(key), rows, get(graphsAtom(key)))
        : new Map<string, ReadonlyMap<string, ConnectionKind>>();
    }),
  );
  const environmentsAtomFamily = Atom.family((key: string) => {
    const [direction, threadKey] = JSON.parse(key) as [FollowDirection, string];
    return Atom.make((get) =>
      followEnvironments(parseThreadKey(threadKey), direction, {
        connected: get(input.connectedEnvironmentIdsAtom),
        graphOf: (id) => get(input.graphAtom(id)),
        linksOf: (id) => get(input.linksAtom(id)),
      }),
    ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-follow-reach:${key}`));
  });
  return {
    neighborhoodAtom: (ref: ScopedThreadRef) => neighborhoodAtom(threadKey(ref)),
    hasConnectionsAtom: (ref: ScopedThreadRef) => hasConnections(threadKey(ref)),
    /** Null while loading and where threads cannot follow each other. */
    rowsAtom: (ref: ScopedThreadRef) => rowsAtomFamily(threadKey(ref)),
    environmentsAtom: (ref: ScopedThreadRef, direction: FollowDirection) =>
      environmentsAtomFamily(JSON.stringify([direction, threadKey(ref)])),
  };
}
