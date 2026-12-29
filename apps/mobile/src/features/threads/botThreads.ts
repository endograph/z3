/**
 * foxnet first-class bots on mobile: `bot` (or legacy `group:bots`) threads live in the pinned
 * Bots header / modal layer rather than Active/Working/Snoozed, while Settled and live Pinned
 * threads stay on their regular shelves.
 */
export { partitionBotThreads } from "@t3tools/client-runtime/state/bots";

import { resolveTideStatus } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isThreadWorking,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  filterVisibleThreadListThreads,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";

export type BotStatusDot =
  | "input"
  | "attention"
  | "failed"
  | "working"
  | "delegating"
  | "waiting"
  | "unread";

export function isNeedsYouStatus(status: BotStatusDot): boolean {
  return status === "input" || status === "attention" || status === "failed";
}

/** The statuses that wait on the user, or null for one that doesn't. */
function resolveNeedsYouDot(
  status: ReturnType<typeof resolveTideStatus>,
): "input" | "attention" | "failed" | null {
  if (status === "input" || status === "action") return "input";
  if (status === "approval" || status === "request" || status === "limited") return "attention";
  return status === "failed" ? "failed" : null;
}

/** Status indicator dot for a bot thread face and modal row, or null when quiet. */
export function resolveBotStatusDot(thread: EnvironmentThreadShell): BotStatusDot | null {
  const status = resolveTideStatus(thread);
  const needsYou = resolveNeedsYouDot(status);
  if (needsYou !== null) return needsYou;
  if (status === "working" || status === "preparing") return "working";
  if (status === "delegating" || status === "waiting") return status;
  if (status === "ready" && threadHasUnseenCompletion(thread)) return "unread";
  return null;
}

function threadKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return `${thread.environmentId}:${thread.id}`;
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
  const needsYou = resolveNeedsYouDot(resolveTideStatus(thread));
  if (needsYou !== null) return needsYou;
  const dot = resolveBotStatusDot(thread);
  if (isWorking(thread)) return dot === "delegating" || dot === "waiting" ? dot : "working";
  return dot === "unread" ? "unread" : null;
}

const ACTIVITY_ORDER: ReadonlyArray<BotStatusDot> = [
  "input",
  "attention",
  "failed",
  "working",
  "delegating",
  "waiting",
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
    for (const thread of status === "working" || status === "delegating" || status === "waiting"
      ? sortWorkingThreadsBySend(group)
      : group) {
      threads.push(thread);
      statuses.push(status);
    }
  }
  return { threads, statuses };
}
