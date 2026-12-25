/**
 * foxnet first-class bots on mobile: `bot` (or legacy `group:bots`) threads live in the pinned
 * Bots header / modal layer rather than Active/Working/Snoozed, while Settled and live Pinned
 * threads stay on their regular shelves.
 */
import { isBotThread } from "@t3tools/contracts/botThreads";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isThreadWorking,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  filterVisibleThreadListThreads,
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";

export type BotStatusDot = "input" | "attention" | "failed" | "working" | "unread";

export function isNeedsYouStatus(status: BotStatusDot): boolean {
  return status === "input" || status === "attention" || status === "failed";
}

/** The statuses that wait on the user, or null for one that doesn't. */
function resolveNeedsYouDot(
  status: ReturnType<typeof resolveThreadListRowStatus>,
): "input" | "attention" | "failed" | null {
  if (status === "input" || status === "action") return "input";
  if (status === "approval" || status === "request" || status === "limited") return "attention";
  return status === "failed" ? "failed" : null;
}

/** Status indicator dot for a bot thread face and modal row, or null when quiet. */
export function resolveBotStatusDot(thread: EnvironmentThreadShell): BotStatusDot | null {
  const status = resolveThreadListRowStatus(thread);
  const needsYou = resolveNeedsYouDot(status);
  if (needsYou !== null) return needsYou;
  if (
    status === "working" ||
    status === "preparing" ||
    (status === "waiting" && thread.runtime?.status === "running")
  ) {
    return "working";
  }
  if (status === "ready" && threadHasUnseenCompletion(thread)) return "unread";
  return null;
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

/** Stable oldest-first bot ordering so avatars never jump around in the Bots row. */
export function sortBotThreadsStable<
  T extends { readonly createdAt: string; readonly environmentId: string; readonly id: string },
>(threads: ReadonlyArray<T>): T[] {
  const time = (value: string) => {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
  };
  return [...threads].sort((left, right) => {
    const byCreated = time(left.createdAt) - time(right.createdAt);
    if (byCreated !== 0 && !Number.isNaN(byCreated)) return byCreated;
    const leftKey = `${left.environmentId}:${left.id}`;
    const rightKey = `${right.environmentId}:${right.id}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

/**
 * Separates first-class bot threads (`bot` tag or legacy `group:bots`) out of the regular thread
 * list. Settled and live Pinned threads stay on their shelves; otherwise bots live exclusively in
 * the pinned Bots bar / modal and ignore Project filters while respecting Environment filters.
 */
export function partitionBotThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly now: string;
  readonly environmentId: EnvironmentId | null;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}): BotThreadsPartition {
  const bots: EnvironmentThreadShell[] = [];
  const nonBots: EnvironmentThreadShell[] = [];
  for (const thread of input.threads) {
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
      (input.environmentId === null || thread.environmentId === input.environmentId);
    if (inScope) bots.push(thread);
  }
  return {
    bots: sortBotThreadsStable(bots),
    nonBots,
  };
}

interface SelectThreadsInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly now: string;
  readonly environmentId: EnvironmentId | null;
  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}

/** Listed threads that pass `include` and are neither snoozed nor settled. */
function selectShownThreads(
  input: SelectThreadsInput,
  include: (thread: EnvironmentThreadShell) => boolean,
): EnvironmentThreadShell[] {
  const visible = filterVisibleThreadListThreads(input.threads, {
    environmentId: input.environmentId,
    scopedProjectKeys: null,
  });
  const shown: EnvironmentThreadShell[] = [];
  for (const thread of visible) {
    if (!include(thread)) continue;
    const key = threadKey(thread);
    const snoozed =
      (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
      effectiveSnoozed(thread, { now: input.now });
    if (snoozed) continue;
    const settled =
      (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
      thread.settledOverride === "settled" &&
      input.queuedThreadKeys?.has(key) !== true;
    if (settled) continue;
    shown.push(thread);
  }
  return shown;
}

export interface ThreadActivity {
  /** Waiting on you, then running, then finished and unread. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** One status per entry of `threads`. */
  readonly statuses: ReadonlyArray<BotStatusDot>;
}

function resolveActivityStatus(
  thread: EnvironmentThreadShell,
  isWorking: (thread: EnvironmentThreadShell) => boolean,
): BotStatusDot | null {
  const needsYou = resolveNeedsYouDot(resolveThreadListRowStatus(thread));
  if (needsYou !== null) return needsYou;
  if (isWorking(thread)) return "working";
  return resolveBotStatusDot(thread) === "unread" ? "unread" : null;
}

const ACTIVITY_ORDER: ReadonlyArray<BotStatusDot> = [
  "input",
  "attention",
  "failed",
  "working",
  "unread",
];

/** Every thread, bots included, that is running or needs the user. */
export function selectActivityThreads(input: SelectThreadsInput): ThreadActivity {
  const isWorking = input.isWorking ?? isThreadWorking;
  const groups = new Map<BotStatusDot, EnvironmentThreadShell[]>();
  selectShownThreads(input, (thread) => {
    return resolveActivityStatus(thread, isWorking) !== null;
  }).forEach((thread) => {
    const status = resolveActivityStatus(thread, isWorking);
    if (status === null) return;
    const group = groups.get(status);
    if (group) group.push(thread);
    else groups.set(status, [thread]);
  });
  const threads: EnvironmentThreadShell[] = [];
  const statuses: BotStatusDot[] = [];
  for (const status of ACTIVITY_ORDER) {
    const group = groups.get(status) ?? [];
    for (const thread of status === "working" ? sortWorkingThreadsBySend(group) : group) {
      threads.push(thread);
      statuses.push(status);
    }
  }
  return { threads, statuses };
}

export function shouldOpenThreadAsBotModal(
  thread:
    | { readonly source?: { readonly tags?: ReadonlyArray<string> | undefined } | undefined }
    | null
    | undefined,
): boolean {
  return isBotThread(thread?.source?.tags);
}

export type BotModalLinkAction =
  | "replace-bot-modal"
  | "open-bot-modal"
  | "dismiss-and-open-thread"
  | "default";

/** Decides how a thread link tapped from the current route interacts with the Bot modal layer. */
export function resolveBotModalLinkAction(input: {
  readonly routeName: string;
  readonly targetIsBot: boolean;
}): BotModalLinkAction {
  if (input.targetIsBot) {
    return input.routeName === "BotThread" ? "replace-bot-modal" : "open-bot-modal";
  }
  return input.routeName === "BotThread" ? "dismiss-and-open-thread" : "default";
}
