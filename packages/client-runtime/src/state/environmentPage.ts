import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Member } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "../connection/model.ts";
import { type EnvironmentConnectionPhase, isSignedOut } from "../connection/presentation.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentShellStatus } from "./environmentShells.ts";
import { type FollowGraph, sourcesOf } from "./follows.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { memberOf, memberThreadOf, type MultiplayerState } from "./multiplayer.ts";
import {
  type createEnvironmentThreadShellAtoms,
  isShownUnderParent,
  movedThreadCopyKeys,
  quietThreadShellList,
} from "./threadShell.ts";

/** How far a list from this environment can be trusted, and whether it takes changes. */
export type EnvironmentAvailability =
  | "online"
  | "syncing"
  | "connecting"
  | "offline"
  /** It waits for the person to sign in again. */
  | "signed-out"
  | "ended";

/** About ten seconds, which a server that only restarts does not need. */
const FAILURES_UNTIL_OFFLINE = 3;

export function environmentAvailability(
  phase: EnvironmentConnectionPhase | undefined,
  shellStatus: EnvironmentShellStatus,
  {
    attempt,
    lastFailure,
    stage,
  }: Pick<SupervisorConnectionState, "attempt" | "lastFailure" | "stage">,
  accessEnded = false,
): EnvironmentAvailability {
  if (accessEnded) return "ended";
  switch (phase) {
    case "connected":
      return shellStatus === "live" ? "online" : "syncing";
    case "connecting":
    case "reconnecting":
      if (stage === "synchronizing") return "syncing";
      if (isSignedOut(lastFailure)) return "signed-out";
      // The connection never stops trying, so a machine that is off would seem about to return.
      return attempt > FAILURES_UNTIL_OFFLINE && lastFailure?.reason !== "approval-pending"
        ? "offline"
        : "connecting";
    case "error":
      return isSignedOut(lastFailure) ? "signed-out" : "offline";
    default:
      return "offline";
  }
}

/** One thread of an environment, whoever's it is. */
export interface EnvironmentPageRow {
  readonly thread: EnvironmentThreadShell;
  /** Whose it is; null in a personal environment. */
  readonly member: Member | null;
  readonly mine: boolean;
  readonly lastActivityAt: string;
  /** Shared by threads that follow each other, which stand together. */
  readonly groupId: ThreadId;
}

const latestActivityOf = ({
  createdAt,
  latestRun,
  latestUserMessageAt,
}: EnvironmentThreadShell): string => {
  let latest = "";
  for (const at of [latestUserMessageAt, latestRun?.requestedAt, latestRun?.completedAt]) {
    if (at != null && at > latest) latest = at;
  }
  return latest || createdAt;
};

/** Newest first; threads that follow each other stand where the newest of them does. */
export function environmentPageRows(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  state: MultiplayerState | null,
  graph: FollowGraph | null,
): ReadonlyArray<EnvironmentPageRow> {
  const listed = new Set(threads.map(({ id }) => id));
  const groupOf = new Map<ThreadId, ThreadId>();
  for (const { id } of threads) {
    if (groupOf.has(id)) continue;
    const open = [id];
    for (let next = open.pop(); next !== undefined; next = open.pop()) {
      groupOf.set(next, id);
      for (const source of sourcesOf(graph, next)) {
        const mutual = sourcesOf(graph, source).includes(next);
        if (mutual && listed.has(source) && !groupOf.has(source)) open.push(source);
      }
    }
  }
  const latest = new Map<ThreadId, string>();
  const rows = threads.map((thread): EnvironmentPageRow => {
    const memberId = state === null ? null : memberThreadOf(state, thread.id).memberId;
    const groupId = groupOf.get(thread.id)!;
    const lastActivityAt = latestActivityOf(thread);
    if (lastActivityAt > (latest.get(groupId) ?? "")) latest.set(groupId, lastActivityAt);
    return {
      thread,
      member: state === null || memberId === null ? null : (memberOf(state, memberId) ?? null),
      mine: memberId === null || memberId === state?.people.me,
      lastActivityAt,
      groupId,
    };
  });
  const before = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  return rows.sort(
    (left, right) =>
      before(latest.get(right.groupId)!, latest.get(left.groupId)!) ||
      before(left.groupId, right.groupId) ||
      before(right.lastActivityAt, left.lastActivityAt) ||
      before(left.thread.id, right.thread.id),
  );
}

export function createEnvironmentPageAtoms(input: {
  readonly multiplayerAtom: (environmentId: EnvironmentId) => Atom.Atom<MultiplayerState | null>;
  readonly graphAtom?: (environmentId: EnvironmentId) => Atom.Atom<FollowGraph | null>;
  readonly shells: Pick<
    ReturnType<typeof createEnvironmentThreadShellAtoms>,
    "threadShellsAtom" | "hiddenThreadKeysAtom" | "delegatedUnderParentAtom"
  >;
}) {
  const visible = quietThreadShellList(
    Atom.make((get) => {
      const threads = get(input.shells.threadShellsAtom);
      const hidden = get(input.shells.hiddenThreadKeysAtom);
      const underParent = get(input.shells.delegatedUnderParentAtom);
      const movedCopies = movedThreadCopyKeys(threads);
      return threads.filter((thread) => {
        if (thread.archivedAt !== null) return false;
        const ref = { environmentId: thread.environmentId, threadId: thread.id };
        const key = threadKey(ref);
        return (
          !hidden.has(key) &&
          !movedCopies.has(key) &&
          !isShownUnderParent(ref, thread.lineage, underParent)
        );
      });
    }),
  );
  const byEnvironment = Atom.make((get) => {
    const groups = new Map<EnvironmentId, EnvironmentThreadShell[]>();
    for (const thread of get(visible)) {
      const group = groups.get(thread.environmentId);
      if (group) group.push(thread);
      else groups.set(thread.environmentId, [thread]);
    }
    return groups;
  });
  return Atom.family((environmentId: EnvironmentId) => {
    const threadsAtom = quietThreadShellList(
      Atom.make((get) => get(byEnvironment).get(environmentId) ?? []),
    );
    return Atom.make((get) =>
      environmentPageRows(
        get(threadsAtom),
        get(input.multiplayerAtom(environmentId)),
        input.graphAtom ? get(input.graphAtom(environmentId)) : null,
      ),
    ).pipe(Atom.withLabel(`environment-page:${environmentId}`));
  });
}

export function filterEnvironmentRows(rows: readonly EnvironmentPageRow[], query: string) {
  const search = query.trim().toLocaleLowerCase();
  return search
    ? rows.filter(({ member, thread }) =>
        [member && "@" + member.name, thread.title, thread.branch].some((value) =>
          value?.toLocaleLowerCase().includes(search),
        ),
      )
    : rows;
}
