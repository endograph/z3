import { isBotThread } from "@t3tools/contracts/botThreads";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { effectiveSnoozed } from "./threadSettled.ts";
import { subagentParent, type EnvironmentThreadShell } from "./models.ts";
import { toSortableTimestamp } from "./threadSort.ts";
import {
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "./threadStatus.ts";

/** A bot unused for longer than this moves behind the active ones. 32 days outlasts a monthly run. */
export const BOT_ACTIVE_WINDOW_MS = 32 * 24 * 60 * 60 * 1000;

const IN_USE_STATUSES: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "action",
  "request",
  "limited",
  "preparing",
  "working",
  "waiting",
]);

export type BotOrderThread = Parameters<typeof resolveThreadListStatus>[0] &
  Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "createdAt" | "latestUserMessageAt" | "latestRun"
  >;

/**
 * The last message sent to the bot or run of it, scheduled ones included. Never `updatedAt`, which
 * a rename, tag, avatar or pin also moves.
 */
function botLastUsedMs(thread: BotOrderThread): number {
  const run = thread.latestRun;
  return Math.max(
    ...[
      thread.createdAt,
      thread.latestUserMessageAt,
      run?.requestedAt,
      run?.startedAt,
      run?.completedAt,
    ].map((at) => toSortableTimestamp(at ?? undefined) ?? 0),
  );
}

/** Running, or waiting on the user. Its environment going offline doesn't change that. */
function isBotInUse(thread: BotOrderThread): boolean {
  return IN_USE_STATUSES.has(resolveThreadListStatus({ ...thread, connectionPhase: undefined }));
}

/**
 * The last moment before `now` that changed the bots' order, so callers re-sort when a bot goes
 * inactive instead of on every clock tick.
 */
export function botOrderTimeMs(threads: ReadonlyArray<BotOrderThread>, nowMs: number): number {
  let latest = 0;
  for (const thread of threads) {
    const inactiveAt = botLastUsedMs(thread) + BOT_ACTIVE_WINDOW_MS + 1;
    if (inactiveAt <= nowMs && inactiveAt > latest) latest = inactiveAt;
  }
  return latest;
}

/** Active bots oldest-first, so faces stay put; then inactive ones, last used first. */
export function sortBotThreads<T extends BotOrderThread>(
  threads: ReadonlyArray<T>,
  nowMs: number,
): T[] {
  return threads
    .map((thread) => {
      const lastUsedMs = botLastUsedMs(thread);
      const active = nowMs - lastUsedMs <= BOT_ACTIVE_WINDOW_MS || isBotInUse(thread);
      return {
        thread,
        inactiveSinceMs: active ? Number.POSITIVE_INFINITY : lastUsedMs,
        createdMs: toSortableTimestamp(thread.createdAt) ?? 0,
        key: `${thread.environmentId}:${thread.id}`,
      };
    })
    .sort((left, right) => {
      if (left.inactiveSinceMs !== right.inactiveSinceMs) {
        return right.inactiveSinceMs > left.inactiveSinceMs ? 1 : -1;
      }
      return (
        left.createdMs - right.createdMs ||
        (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
      );
    })
    .map(({ thread }) => thread);
}

/** Faces for the bot row. When they don't all fit, the last slot holds the `+N` count. */
export function layoutBotRow(total: number, maxSlots: number) {
  const slots = Math.max(1, Math.floor(maxSlots));
  const visibleCount = total <= slots ? total : slots - 1;
  return { visibleCount, overflowCount: total - visibleCount };
}

export interface BotThreadsPartition {
  /** First-class bots shown in the pinned Bots bar and modal (sorted stably, oldest first). */
  readonly bots: ReadonlyArray<EnvironmentThreadShell>;
  /** All non-bot threads (plus explicitly Settled or live Pinned bots) for regular shelves. */
  readonly nonBots: ReadonlyArray<EnvironmentThreadShell>;
}

function threadKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return `${thread.environmentId}:${thread.id}`;
}

/**
 * Separates first-class bot threads (`bot` tag or legacy `group:bots`) out of the regular thread
 * list. Settled and live Pinned threads stay on their shelves; otherwise bots live exclusively in
 * the pinned Bots bar / modal across all workspaces.
 * `bots` come unsorted: `now` may lag the clock, which their order depends on.
 */
export function partitionBotThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly botCandidates?: ReadonlyArray<EnvironmentThreadShell> | undefined;
  readonly now: string;
  readonly environmentId: EnvironmentId | null;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}): BotThreadsPartition {
  const bots: EnvironmentThreadShell[] = [];
  const nonBots: EnvironmentThreadShell[] = [];
  for (const thread of input.botCandidates ?? input.threads) {
    if (!isBotThread(thread.source?.tags)) {
      nonBots.push(thread);
      continue;
    }
    const key = threadKey(thread);
    const snoozed =
      (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
      effectiveSnoozed(thread, { now: input.now });
    const settled =
      (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
      thread.settledOverride === "settled" &&
      input.queuedThreadKeys?.has(key) !== true;
    if (!snoozed && (settled || thread.pinnedAt != null)) {
      nonBots.push(thread);
      continue;
    }
    const inScope =
      thread.archivedAt === null &&
      isListedThreadLineage(thread.lineage) &&
      (input.botCandidates !== undefined ||
        input.environmentId === null ||
        thread.environmentId === input.environmentId);
    if (inScope) bots.push(thread);
  }
  if (input.botCandidates) {
    const keys = new Set(bots.map(threadKey));
    return {
      bots,
      nonBots: keys.size ? input.threads.filter((t) => !keys.has(threadKey(t))) : input.threads,
    };
  }
  return { bots, nonBots };
}

export function resolveTideStatus(
  thread: Parameters<typeof resolveThreadListRowStatus>[0] &
    Pick<EnvironmentThreadShell, "hasWorkingDescendant">,
): ThreadListStatus {
  const status = resolveThreadListRowStatus(thread);
  // The count includes unfinished agents parked on processes or other agents.
  if (status === "waiting" || (status === "working" && thread.runtime?.status === "waiting")) {
    return thread.hasWorkingDescendant ? "working" : "waiting";
  }
  return status;
}

export interface AttentionBranch {
  readonly depth: number;
  readonly count: number;
  readonly expanded: boolean;
  readonly empty: boolean;
}

export function toggleAttentionBranch(previous: ReadonlySet<string>, key: string) {
  const next = new Set(previous);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Only the returned rows participate in summary generation and keyboard navigation. */
export function attentionTree(
  roots: readonly EnvironmentThreadShell[],
  shells: readonly EnvironmentThreadShell[],
  expanded: ReadonlySet<string>,
) {
  const children = new Map<string, EnvironmentThreadShell[]>();
  const rootKeys = new Set(roots.map(threadKey));
  for (const shell of shells) {
    const parent = subagentParent(shell.environmentId, shell);
    if (
      !parent ||
      shell.archivedAt !== null ||
      shell.lineage.sideChat ||
      rootKeys.has(threadKey(shell))
    )
      continue;
    const key = `${parent.environmentId}:${parent.threadId}`;
    const siblings = children.get(key);
    if (siblings) siblings.push(shell);
    else children.set(key, [shell]);
  }

  const branches = new Map<string, AttentionBranch>();
  const rows: EnvironmentThreadShell[] = [];
  let emptyBranches = 0;
  function visit(thread: EnvironmentThreadShell, depth: number) {
    const key = threadKey(thread);
    if (branches.has(key)) return;
    rows.push(thread);
    const start =
      thread.latestRun?.startedAt ??
      thread.latestRun?.requestedAt ??
      thread.runtime?.activityStartedAt;
    const agents = (children.get(key) ?? []).filter(
      (child) =>
        child.hasWorkingDescendant ||
        resolveTideStatus(child) !== "ready" ||
        (start && Date.parse(child.latestRun?.completedAt ?? child.updatedAt) >= Date.parse(start)),
    );
    const count = Math.max(agents.length, thread.runningSubagentCount ?? 0);
    const open = count > 0 && expanded.has(key);
    branches.set(key, { depth, count, expanded: open, empty: agents.length === 0 });
    if (!open) return;
    if (!agents.length) emptyBranches++;
    for (const child of agents) visit(child, depth + 1);
  }
  for (const root of roots) visit(root, 0);
  return { rows, branches, emptyBranches };
}
