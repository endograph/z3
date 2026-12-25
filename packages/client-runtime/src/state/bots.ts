import type { EnvironmentThreadShell } from "./models.ts";
import { toSortableTimestamp } from "./threadSort.ts";
import { resolveThreadListStatus, type ThreadListStatus } from "./threadStatus.ts";

/** A bot unused for longer than this moves behind the active ones. 32 days outlasts a monthly run. */
export const BOT_ACTIVE_WINDOW_MS = 32 * 24 * 60 * 60 * 1000;
export const BOT_ROW_MAX_ROWS = 2;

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

/** Faces for a bot row that wraps once. Past two full rows, the last slot holds the `+N` count. */
export function layoutBotRow(total: number, slotsPerRow: number) {
  const slots = Math.max(1, Math.floor(slotsPerRow));
  const capacity = slots * BOT_ROW_MAX_ROWS;
  const rows = Math.min(BOT_ROW_MAX_ROWS, Math.max(1, Math.ceil(total / slots)));
  const visibleCount = total <= capacity ? total : capacity - 1;
  return { rows, visibleCount, overflowCount: total - visibleCount };
}
