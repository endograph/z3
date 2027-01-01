/**
 * foxnet first-class Bots sidebar state and Status-mode logic (pure, no atoms or storage).
 * Live store & legacy `group:bots` migration live in `sidebarBotsStore.ts`.
 */
import { isBotThread, planBotTagChanges } from "@t3tools/contracts/botThreads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type BotOrderKeyOf,
  type LocalBotOrder,
  resolveTideStatus,
  sortBotThreads,
} from "@t3tools/client-runtime/state/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isThreadWorking,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  filterVisibleThreadListThreads,
  partitionThreadList,
  type PartitionThreadListInput,
  resolveThreadListSection,
} from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import * as Schema from "effect/Schema";

export const SIDEBAR_BOTS_STORAGE_KEY = "foxnet:sidebar-bots:v1";
/** A pending bot tag write that never lands (thread deleted, permission gone) is dropped after this. */
export const PENDING_BOT_ASSIGNMENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const BOTS_STATUS_COOLDOWN_MS = 30 * 60 * 1000;
export const DEFAULT_BOTS_FACEPILE_SLOTS = 6;

export interface PendingBotAssignment {
  readonly isBot: boolean;
  readonly at: string;
}

export interface LocalSidebarBotsState {
  readonly version: 1;
  /** Per-device collapse state for the Bots Status-mode section (defaults collapsed). */
  readonly collapsed: boolean;
  /** scopedThreadKey -> bot tag writes waiting for the thread's server. */
  readonly pending: Readonly<Record<string, PendingBotAssignment>>;
  /** Where bots were dragged to, until their servers have it. Absent before the first drag. */
  readonly order?: LocalBotOrder;
}

export const EMPTY_LOCAL_SIDEBAR_BOTS_STATE: LocalSidebarBotsState = {
  version: 1,
  collapsed: true,
  pending: {},
};

const PendingBotAssignmentSchema = Schema.Struct({
  isBot: Schema.Boolean,
  at: Schema.String,
});

export const StoredLocalSidebarBotsStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  collapsed: Schema.Boolean,
  pending: Schema.Record(Schema.String, PendingBotAssignmentSchema),
  order: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const decodeStoredLocalBotsState = Schema.decodeSync(
  Schema.fromJsonString(StoredLocalSidebarBotsStateSchema),
);

export function decodeLocalSidebarBotsState(raw: string): LocalSidebarBotsState {
  return decodeStoredLocalBotsState(raw);
}

export interface SidebarBotsThreadInput {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly source?: { readonly tags?: ReadonlyArray<string> | undefined } | undefined;
}

export function sidebarBotsThreadKey(thread: SidebarBotsThreadInput): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function resolveIsBotThread(
  tags: ReadonlyArray<string> | null | undefined,
  pending?: PendingBotAssignment | undefined,
): boolean {
  if (pending !== undefined) return pending.isBot;
  return isBotThread(tags);
}

export function setPendingBotAssignments(
  state: LocalSidebarBotsState,
  threadKeys: readonly string[],
  isBot: boolean,
  at: string,
): LocalSidebarBotsState {
  if (threadKeys.length === 0) return state;
  const pending = { ...state.pending };
  for (const threadKey of threadKeys) pending[threadKey] = { isBot, at };
  if (isBot || state.order === undefined) return { ...state, pending };
  // A bot marked again later starts without its old place, as on its server.
  const order = { ...state.order };
  for (const threadKey of threadKeys) delete order[threadKey];
  return { ...state, pending, order };
}

export function setLocalBotOrder(
  state: LocalSidebarBotsState,
  order: LocalBotOrder,
): LocalSidebarBotsState {
  return state.order === order ? state : { ...state, order };
}

export function setLocalBotsCollapsed(
  state: LocalSidebarBotsState,
  collapsed: boolean,
): LocalSidebarBotsState {
  if (state.collapsed === collapsed) return state;
  return { ...state, collapsed };
}

function timestampMs(value: string | undefined): number {
  if (value === undefined) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/** Keeps pending bot tag writes that still need applying and are younger than `maxAgeMs`. */
export function prunePendingBotAssignments(input: {
  readonly pending: Readonly<Record<string, PendingBotAssignment>>;
  readonly tagsByThreadKey: ReadonlyMap<string, ReadonlyArray<string> | undefined>;
  readonly nowMs: number;
  readonly maxAgeMs: number;
}): Readonly<Record<string, PendingBotAssignment>> {
  let changed = false;
  const next: Record<string, PendingBotAssignment> = {};
  for (const [threadKey, assignment] of Object.entries(input.pending)) {
    const tooOld = input.nowMs - timestampMs(assignment.at) > input.maxAgeMs;
    const settled =
      input.tagsByThreadKey.has(threadKey) &&
      planBotTagChanges(input.tagsByThreadKey.get(threadKey), assignment.isBot).length === 0;
    if (tooOld || settled) {
      changed = true;
      continue;
    }
    next[threadKey] = assignment;
  }
  return changed ? next : input.pending;
}

export interface BotStatusThreadInput extends ThreadListStatusInput {
  readonly lastVisitedAt?: string | null | undefined;
  readonly latestRun?: { readonly completedAt?: string | null | undefined } | null | undefined;
}

/** True when a bot has active/attention status that stays promoted above the quiet facepile. */
export function isBotActiveInStatusMode(
  thread: Parameters<typeof resolveTideStatus>[0] & Parameters<typeof hasUnseenCompletion>[0],
): boolean {
  return resolveBotStatusDot(thread) !== null;
}

function resolveBotInteractionMs(
  thread: Pick<BotStatusThreadInput, "lastVisitedAt" | "latestRun">,
): number | null {
  let latest: number | null = null;
  for (const value of [thread.lastVisitedAt, thread.latestRun?.completedAt]) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (!Number.isNaN(ms) && (latest === null || ms > latest)) {
      latest = ms;
    }
  }
  return latest;
}

export interface BotsStatusRetentionState {
  readonly activeListKey: string;
  readonly retainedUntilByKey: ReadonlyMap<string, number>;
}

export function botsStatusRetentionEqual(
  a: BotsStatusRetentionState,
  b: BotsStatusRetentionState,
): boolean {
  if (a.activeListKey !== b.activeListKey) return false;
  if (a.retainedUntilByKey.size !== b.retainedUntilByKey.size) return false;
  for (const [key, untilA] of a.retainedUntilByKey) {
    if (b.retainedUntilByKey.get(key) !== untilA) return false;
  }
  return true;
}

/**
 * While `activeListKey` is unchanged, retained bots stay latched even past their 30-min cooldown;
 * once Active shifts, expired bots release back into the facepile.
 */
export function resolveRetainedBotThreads(input: {
  readonly retention: BotsStatusRetentionState;
  readonly activeListKey: string;
  readonly nowMs: number;
}): ReadonlyMap<string, number> | undefined {
  const prev = input.retention.retainedUntilByKey;
  if (prev.size === 0) return undefined;
  if (input.retention.activeListKey === input.activeListKey) return prev;
  const stillCooling = new Map<string, number>();
  for (const [key, untilMs] of prev) {
    if (untilMs > input.nowMs) stillCooling.set(key, untilMs);
  }
  return stillCooling.size > 0 ? stillCooling : undefined;
}

export function partitionBotStatusThreads<
  T extends Parameters<typeof isBotActiveInStatusMode>[0] & BotStatusThreadInput,
>(input: {
  readonly members: readonly T[];
  readonly getKey: (thread: T) => string;
  readonly routeThreadKey: string | null;
  readonly expanded: boolean;
  readonly nowMs: number;
  readonly cooldownMs?: number | undefined;
  readonly retainedUntilByKey?: ReadonlyMap<string, number> | undefined;
  readonly dismissedAtMs?: number | undefined;
  readonly dismissedRouteThreadKey?: string | null | undefined;
  readonly getLastVisitedAt?: (thread: T, key: string) => string | undefined;
}): {
  readonly visibleThreads: readonly T[];
  readonly quietThreads: readonly T[];
  readonly nextRetainedUntilByKey: ReadonlyMap<string, number>;
} {
  const cooldownMs = input.cooldownMs ?? BOTS_STATUS_COOLDOWN_MS;
  const dismissedAtMs = input.dismissedAtMs ?? null;
  const nextRetained = new Map<string, number>();

  if (input.expanded) {
    for (const thread of input.members) {
      const key = input.getKey(thread);
      const effectiveThread =
        input.getLastVisitedAt === undefined
          ? thread
          : { ...thread, lastVisitedAt: input.getLastVisitedAt(thread, key) };
      const isLive = key === input.routeThreadKey || isBotActiveInStatusMode(effectiveThread);
      const interactionMs = resolveBotInteractionMs(effectiveThread);
      const timestampUntil = interactionMs !== null ? interactionMs + cooldownMs : 0;
      const prevUntil = input.retainedUntilByKey?.get(key) ?? 0;
      const until = Math.max(
        isLive ? input.nowMs + cooldownMs : 0,
        timestampUntil > input.nowMs ? timestampUntil : 0,
        prevUntil > input.nowMs ? prevUntil : 0,
      );
      if (until > input.nowMs) nextRetained.set(key, until);
    }
    return {
      visibleThreads: input.members,
      quietThreads: [],
      nextRetainedUntilByKey: nextRetained,
    };
  }

  const promoted: T[] = [];
  const quiet: T[] = [];
  for (const thread of input.members) {
    const key = input.getKey(thread);
    const effectiveThread =
      input.getLastVisitedAt === undefined
        ? thread
        : { ...thread, lastVisitedAt: input.getLastVisitedAt(thread, key) };
    const isRouteRow = key === input.routeThreadKey && key !== input.dismissedRouteThreadKey;
    const isLive = isRouteRow || isBotActiveInStatusMode(effectiveThread);
    const interactionMs = resolveBotInteractionMs(effectiveThread);
    const interactionAfterDismiss =
      interactionMs !== null && (dismissedAtMs === null || interactionMs > dismissedAtMs);
    const timestampUntil = interactionAfterDismiss ? interactionMs + cooldownMs : 0;
    const withinTimestampCooldown = timestampUntil > input.nowMs;
    const prevUntil = input.retainedUntilByKey?.get(key);

    if (isLive || withinTimestampCooldown || prevUntil !== undefined) {
      promoted.push(thread);
      const until = Math.max(
        isLive ? input.nowMs + cooldownMs : 0,
        withinTimestampCooldown ? timestampUntil : 0,
        prevUntil ?? 0,
      );
      nextRetained.set(key, until);
    } else {
      quiet.push(thread);
    }
  }
  return {
    visibleThreads: promoted,
    quietThreads: quiet,
    nextRetainedUntilByKey: nextRetained,
  };
}

export function computeBotsFacepileSlotCapacity(width: number): number {
  if (!Number.isFinite(width) || width <= 0) {
    return DEFAULT_BOTS_FACEPILE_SLOTS;
  }
  return Math.max(1, Math.floor((width + 4) / 36));
}

const ACTIVITY_ORDER = ["input", "attention", "failed", "working", "waiting", "unread"] as const;
export type BotStatusDot = (typeof ACTIVITY_ORDER)[number];

export function resolveBotStatusDot(
  thread: Parameters<typeof resolveTideStatus>[0] & Parameters<typeof hasUnseenCompletion>[0],
): BotStatusDot | null {
  const status = resolveTideStatus(thread);
  if (status === "input" || status === "action") return "input";
  if (status === "approval" || status === "request" || status === "limited") {
    return "attention";
  }
  if (status === "failed") return "failed";
  if (status === "working" || status === "preparing") return "working";
  if (status === "waiting") return "waiting";
  if (status === "ready" && hasUnseenCompletion(thread)) return "unread";
  return null;
}

export function selectDesktopActivity(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly serverConfigs: ReadonlyMap<EnvironmentId, unknown> | ReadonlySet<EnvironmentId>;
  readonly now: string;
  readonly delegatedUnderParent?: ReadonlySet<string> | undefined;
}) {
  const visible = filterVisibleThreadListThreads(input.threads, {
    scopedProjectKeys: null,
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const groups: Record<BotStatusDot, EnvironmentThreadShell[]> = {
    input: [],
    attention: [],
    failed: [],
    working: [],
    waiting: [],
    unread: [],
  };
  const available = new Map<string, EnvironmentThreadShell>();
  for (const thread of visible) {
    const configLoaded = input.serverConfigs.has(thread.environmentId);
    if (configLoaded && thread.settledOverride === "settled") continue;
    if (configLoaded && effectiveSnoozed(thread, { now: input.now })) continue;
    available.set(sidebarBotsThreadKey(thread), thread);
    const dot = resolveBotStatusDot(thread);
    if (dot === "input" || dot === "attention" || dot === "failed") groups[dot].push(thread);
    else if (isThreadWorking(thread)) {
      groups[dot === "waiting" ? "waiting" : "working"].push(thread);
    } else if (dot === "unread") groups.unread.push(thread);
  }
  groups.working = sortWorkingThreadsBySend(groups.working);
  groups.waiting = sortWorkingThreadsBySend(groups.waiting);
  const ticks: { key: string; status: BotStatusDot }[] = [];
  for (const status of ACTIVITY_ORDER) {
    if (status === "unread") {
      if (groups.unread.length) ticks.push({ key: "unread", status });
      break;
    }
    for (const thread of groups[status]) {
      if (ticks.length === 5) break;
      ticks.push({ key: sidebarBotsThreadKey(thread), status });
    }
  }
  return { threads: ACTIVITY_ORDER.flatMap((status) => groups[status]), groups, ticks, available };
}

/**
 * Cross-project standing Bot threads (same lifecycle exclusion rules as the sidebar: settled and
 * live pinned threads stay in their own sections), in the bot row's order.
 */
export function selectDesktopBotThreads<T extends EnvironmentThreadShell>(input: {
  readonly threads: readonly T[];
  readonly botThreadKeys: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, unknown> | ReadonlySet<EnvironmentId>;
  readonly now: string;
  readonly orderKeyOf: BotOrderKeyOf;
  readonly delegatedUnderParent?: ReadonlySet<string> | undefined;
}): T[] {
  if (input.botThreadKeys.size === 0) return [];
  const visible = filterVisibleThreadListThreads(input.threads, {
    scopedProjectKeys: null,
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const bots: T[] = [];
  for (const thread of visible) {
    if (!input.botThreadKeys.has(sidebarBotsThreadKey(thread))) continue;
    const configLoaded = input.serverConfigs.has(thread.environmentId);
    const section = resolveThreadListSection({
      snoozed: configLoaded && effectiveSnoozed(thread, { now: input.now }),
      settled: configLoaded && thread.settledOverride === "settled",
      pinned: thread.pinnedAt != null,
    });
    if (section === "pinned" || section === "settled") continue;
    bots.push(thread);
  }
  return sortBotThreads(bots, Date.parse(input.now), input.orderKeyOf);
}

/** Pinned and settled rows keep their place. Bots can come from outside the active workspace. */
export function partitionWithSidebarBots(
  input: PartitionThreadListInput<EnvironmentThreadShell> & {
    readonly globalBots: readonly EnvironmentThreadShell[];
    readonly serverConfigs: ReadonlySet<EnvironmentId>;
    readonly optimisticDrop: { readonly key: string } | null;
  },
) {
  const {
    threads,
    globalBots,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    now: preciseNow,
  } = input;
  const botBucket: EnvironmentThreadShell[] = [];
  const botLifecycle = new Map<string, ReturnType<typeof resolveThreadListSection>>();
  for (const thread of filterVisibleThreadListThreads(globalBots, {
    scopedProjectKeys: null,
    delegatedUnderParent,
  })) {
    const threadKey = sidebarBotsThreadKey(thread);
    if (optimisticDrop?.key === threadKey) continue;

    const configLoaded = serverConfigs.has(thread.environmentId);
    const lifecycleSection = resolveThreadListSection({
      snoozed: configLoaded && effectiveSnoozed(thread, { now: preciseNow }),
      settled: configLoaded && thread.settledOverride === "settled",
      pinned: thread.pinnedAt != null,
    });
    // Settled and live Pinned threads win over Bots; otherwise Bots beats Active/Working/Snoozed.
    if (lifecycleSection === "pinned" || lifecycleSection === "settled") continue;
    botBucket.push(thread);
    botLifecycle.set(threadKey, lifecycleSection);
  }

  // With no bots to separate, use the upstream partition's visibility pass.
  if (!botLifecycle.size)
    return {
      ...partitionThreadList(input),
      unsortedBotThreads: botBucket,
      botLifecycleByKey: botLifecycle,
    };
  const visibleThreads = filterVisibleThreadListThreads(threads, input);
  const partition = partitionThreadList({
    ...input,
    threads: visibleThreads.filter((thread) => !botLifecycle.has(sidebarBotsThreadKey(thread))),
  });
  return {
    ...partition,
    visibleThreads,
    unsortedBotThreads: botBucket,
    botLifecycleByKey: botLifecycle,
  };
}

export function scopedBotSearch(
  searchable: readonly EnvironmentThreadShell[],
  visible: readonly EnvironmentThreadShell[],
  lifecycle: ReadonlyMap<string, unknown>,
) {
  if (!lifecycle.size) return searchable;
  const keys = new Set(visible.map(sidebarBotsThreadKey));
  return searchable.filter(
    (thread) =>
      !lifecycle.has(sidebarBotsThreadKey(thread)) || keys.has(sidebarBotsThreadKey(thread)),
  );
}
