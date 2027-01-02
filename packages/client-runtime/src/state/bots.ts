import { botOrderKey, isBotOrderKey, isBotThread } from "@t3tools/contracts/botThreads";
import {
  isListedThreadLineage,
  isProviderNativeSubagentThread,
} from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { linkedCaptainOf } from "./captain.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { subagentParent, type EnvironmentThreadShell } from "./models.ts";
import { type ThreadMoveDestination, threadOrderAfterMove } from "./threadOrder.ts";
import { planPinnedReorder, toSortableTimestamp } from "./threadSort.ts";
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
  > &
  Partial<BotTags>;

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

type BotRef = Pick<EnvironmentThreadShell, "environmentId" | "id">;

/** The place a bot was dragged to, as an order key; null for one nobody placed. */
export type BotOrderKeyOf = (thread: BotRef & Partial<BotTags>) => string | null;
type BotTags = { readonly source: { readonly tags?: ReadonlyArray<string> | undefined } };

/** Order keys kept on this device, by `environmentId:threadId`. They win over saved ones. */
export type LocalBotOrder = Readonly<Record<string, string>>;

/** Another person's saved order says nothing about this person's list. */
export function createBotOrderKeyOf(
  local: LocalBotOrder,
  isSomeoneElses: (thread: BotRef) => boolean,
): BotOrderKeyOf {
  return (thread) => {
    const kept = local[threadKey(thread)];
    if (kept !== undefined && isBotOrderKey(kept)) return kept;
    return isSomeoneElses(thread) ? null : botOrderKey(thread.source?.tags);
  };
}

/**
 * Placed bots in their saved order, however long unused. Then the others: active ones
 * oldest-first, so faces stay put, and inactive ones, last used first.
 */
export function sortBotThreads<T extends BotOrderThread>(
  threads: ReadonlyArray<T>,
  nowMs: number,
  orderKeyOf: BotOrderKeyOf,
): T[] {
  return threads
    .map((thread) => {
      const lastUsedMs = botLastUsedMs(thread);
      const active = nowMs - lastUsedMs <= BOT_ACTIVE_WINDOW_MS || isBotInUse(thread);
      return {
        thread,
        orderKey: orderKeyOf(thread),
        inactiveSinceMs: active ? Number.POSITIVE_INFINITY : lastUsedMs,
        createdMs: toSortableTimestamp(thread.createdAt) ?? 0,
        key: threadKey(thread),
      };
    })
    .sort((left, right) => {
      if (left.orderKey !== right.orderKey) {
        if (left.orderKey === null) return 1;
        return right.orderKey === null || left.orderKey < right.orderKey ? -1 : 1;
      }
      if (left.orderKey === null && left.inactiveSinceMs !== right.inactiveSinceMs) {
        return right.inactiveSinceMs > left.inactiveSinceMs ? 1 : -1;
      }
      return (
        left.createdMs - right.createdMs ||
        (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
      );
    })
    .map(({ thread }) => thread);
}

/**
 * Plans a bot's move. The first one places every bot, which fixes the order on screen. Later ones
 * place the moved bot, and any unplaced bots it now follows; the rest already come after it.
 * `ordered` is the list on screen, `bots` also the ones it leaves out, whose keys stay reserved.
 */
export function createBotMovePlanner(input: {
  readonly ordered: ReadonlyArray<BotRef & Partial<BotTags>>;
  readonly bots?: ReadonlyArray<BotRef & Partial<BotTags>> | undefined;
  readonly orderKeyOf: BotOrderKeyOf;
}) {
  const orderedIds = input.ordered.map(threadKey);
  const savedKeys = new Map(
    [...(input.bots ?? []), ...input.ordered].map((bot) => [threadKey(bot), input.orderKeyOf(bot)]),
  );
  const anyPlaced = orderedIds.some((id) => savedKeys.get(id) != null);
  // Every bot can be placed: a key its server can't take stays on this device.
  const writableIds = new Set(orderedIds);
  return (
    movedId: string,
    destination: ThreadMoveDestination,
  ): ReadonlyMap<string, string> | null => {
    const nextIds = threadOrderAfterMove(orderedIds, movedId, destination);
    if (nextIds === null) return null;
    const placeAll = () => {
      const visible = new Set(nextIds);
      const hiddenKeys = new Map([...savedKeys].filter(([id]) => !visible.has(id)));
      return planPinnedReorder({ orderedIds: nextIds, keysById: hiddenKeys, movedId });
    };
    const placed = new Map<string, string>();
    if (anyPlaced) {
      const keysById = new Map(savedKeys);
      const movedIndex = nextIds.indexOf(movedId);
      const following = nextIds.findIndex((id, i) => i > movedIndex && savedKeys.get(id) == null);
      const placedIds = following < 0 ? nextIds : nextIds.slice(0, following);
      for (const [index, id] of placedIds.entries()) {
        if (id !== movedId && keysById.get(id) != null) continue;
        const assignments = planPinnedReorder({
          orderedIds: id === movedId ? placedIds : placedIds.slice(0, index + 1),
          keysById,
          movedId: id,
          writableIds,
        });
        for (const { id: assigned, orderKey } of assignments) {
          keysById.set(assigned, orderKey);
          placed.set(assigned, orderKey);
        }
      }
    }
    // Many moves into one gap make its keys longer, up to the tag limit.
    if (anyPlaced && [...placed.values()].every(isBotOrderKey)) return placed;
    return new Map(placeAll().map(({ id, orderKey }) => [id, orderKey]));
  };
}

/** The button at the bot row's end. It holds the caret, and the count of bots that don't fit. */
export function botsToggleWidth(overflowCount: number): number {
  return overflowCount > 0 ? 32 + 8 * String(overflowCount).length : 28;
}

/** How many faces fit in the bot row beside its button. */
export function layoutBotRow(
  total: number,
  row: {
    readonly width: number;
    readonly faceSize: number;
    readonly gap: number;
    /** The least room between the last face and the button. */
    readonly toggleGap: number;
  },
) {
  const fitting = (overflowCount: number) =>
    Math.floor(
      (row.width - botsToggleWidth(overflowCount) - row.toggleGap + row.gap) /
        (row.faceSize + row.gap),
    );
  // A longer count takes more room, so start from the most bots it could hide.
  const visibleCount =
    total <= fitting(0) ? total : Math.max(1, Math.min(total - 1, fitting(total - 1)));
  return { visibleCount, overflowCount: total - visibleCount };
}

/**
 * Whether a captain runs this bot, which then lists under its captain too. Only for bots: a shell
 * does not tell a thread that was taken over from one that was delegated, which has no bot tag.
 */
export const isTakenOverBot = (
  thread: Pick<EnvironmentThreadShell, "lineage" | "delegatedFrom" | "source">,
): boolean =>
  linkedCaptainOf(thread) !== null ||
  (thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.workflowStep !== true &&
    !isProviderNativeSubagentThread(thread.source));

export interface BotThreadsPartition {
  /** First-class bots shown in the pinned Bots bar and modal (sorted stably, oldest first). */
  readonly bots: ReadonlyArray<EnvironmentThreadShell>;
  /** All non-bot threads (plus explicitly Settled or live Pinned bots) for regular shelves. */
  readonly nonBots: ReadonlyArray<EnvironmentThreadShell>;
}

function threadKey(thread: BotRef): string {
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
    const takenOver = isTakenOverBot(thread);
    // The Pinned section does not list a thread under a captain.
    if (!snoozed && (settled || (thread.pinnedAt != null && !takenOver))) {
      nonBots.push(thread);
      continue;
    }
    const inScope =
      thread.archivedAt === null &&
      (takenOver || isListedThreadLineage(thread.lineage)) &&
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
