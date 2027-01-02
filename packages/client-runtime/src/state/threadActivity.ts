import { resolveTideStatus } from "./bots.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking, sortWorkingThreadsBySend } from "./threadInbox.ts";
import { filterVisibleThreadListThreads, threadHasUnseenCompletion } from "./threadList.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

export type BotStatusDot = "input" | "attention" | "failed" | "working" | "waiting" | "unread";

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
  if (status === "waiting") return "waiting";
  if (status === "ready" && threadHasUnseenCompletion(thread)) return "unread";
  return null;
}

/** The bots a closed bots area leaves in the thread list, in saved order within each priority. */
export function visibleMobileBots(bots: readonly EnvironmentThreadShell[]) {
  const needsYou: EnvironmentThreadShell[] = [];
  const unread: EnvironmentThreadShell[] = [];
  const busy: EnvironmentThreadShell[] = [];
  for (const bot of bots) {
    const dot = resolveBotStatusDot(bot);
    if (dot === null) continue;
    const group = isNeedsYouStatus(dot) ? needsYou : dot === "unread" ? unread : busy;
    if (group.length < 2) group.push(bot);
    if (needsYou.length === 2) return needsYou;
  }
  return [...needsYou, ...unread, ...busy].slice(0, 2);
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
  if (isWorking(thread)) return dot === "waiting" ? "waiting" : "working";
  return dot === "unread" ? "unread" : null;
}

const ACTIVITY_ORDER: ReadonlyArray<BotStatusDot> = [
  "input",
  "attention",
  "failed",
  "working",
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
    for (const thread of status === "working" || status === "waiting"
      ? sortWorkingThreadsBySend(group)
      : group) {
      threads.push(thread);
      statuses.push(status);
    }
  }
  return { threads, statuses };
}

const MAX_FALLBACK_CHARS = 160;
function cleanMarkdownSnippet(raw: string): string {
  return raw
    .replace(/<t3_code_instructions>[\s\S]*?<\/t3_code_instructions>/giu, " ")
    .replace(/<runtime_info>[\s\S]*?<\/runtime_info>/giu, " ")
    .replace(/<\/?user_request>/giu, " ")
    .replace(/```[\s\S]*?```/gu, " [code] ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/^[#>*\-\s]+/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Instant zero-latency fallback preview extracted directly from the thread shell. */
export function extractInstantThreadPreview(thread: EnvironmentThreadShell): string | null {
  if (thread.goal?.status === "active" && thread.goal.objective.trim().length > 0) {
    const cleanGoal = cleanMarkdownSnippet(thread.goal.objective);
    if (cleanGoal.length > 0) {
      return cleanGoal.length <= MAX_FALLBACK_CHARS
        ? cleanGoal
        : `${cleanGoal.slice(0, MAX_FALLBACK_CHARS - 1).trimEnd()}…`;
    }
  }
  if (thread.runtime?.status === "failed" && thread.runtime.lastError?.trim()) {
    const cleanErr = cleanMarkdownSnippet(thread.runtime.lastError);
    if (cleanErr.length > 0) {
      return cleanErr.length <= MAX_FALLBACK_CHARS
        ? cleanErr
        : `${cleanErr.slice(0, MAX_FALLBACK_CHARS - 1).trimEnd()}…`;
    }
  }
  // Its chat hides what it writes, so its own status line stands in.
  if (thread.captain) return thread.captain.status ?? null;
  const latest = thread.source.latestVisibleMessage;
  if (!latest) return null;
  const cleaned = cleanMarkdownSnippet(latest.text);
  if (!cleaned) return null;
  const prefixed = latest.role === "user" ? `You: ${cleaned}` : cleaned;
  if (prefixed.length <= MAX_FALLBACK_CHARS) return prefixed;
  return `${prefixed.slice(0, MAX_FALLBACK_CHARS - 1).trimEnd()}…`;
}
