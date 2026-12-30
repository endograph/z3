import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import {
  BOTS_STATUS_COOLDOWN_MS,
  computeBotsFacepileSlotCapacity,
  decodeLocalSidebarBotsState,
  isBotActiveInStatusMode,
  partitionBotStatusThreads,
  prunePendingBotAssignments,
  resolveBotStatusDot,
  resolveIsBotThread,
  resolveRetainedBotThreads,
  selectDesktopBotThreads,
  selectDesktopActivity,
  setLocalBotOrder,
  setPendingBotAssignments,
  type BotsStatusRetentionState,
} from "../sidebarBots";
import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";

type TestBotThread = Parameters<typeof isBotActiveInStatusMode>[0] & {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly createdAt: string;
  readonly lastVisitedAt?: string | null | undefined;
};

function makeBot(id: string, overrides: Partial<TestBotThread> = {}): TestBotThread {
  return {
    id: id as ThreadId,
    environmentId: "env-1" as EnvironmentId,
    createdAt: "2026-12-01T00:00:00.000Z",
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingGuestMessageCount: 0,
    latestRun: { status: "completed", completedAt: "2026-12-01T00:00:00.000Z" },
    lastVisitedAt: "2026-12-01T01:00:00.000Z",
    ...overrides,
  } as TestBotThread;
}

describe("sidebarBots", () => {
  it("resolves pending bot toggles ahead of server tags and prunes settled writes", () => {
    expect(resolveIsBotThread(["bot"], undefined)).toBe(true);
    expect(resolveIsBotThread(["group:bots"], undefined)).toBe(true);
    expect(resolveIsBotThread(["ops"], { isBot: true, at: "2026-12-08T00:00:00.000Z" })).toBe(true);
    expect(resolveIsBotThread(["bot"], { isBot: false, at: "2026-12-08T00:00:00.000Z" })).toBe(
      false,
    );

    const pending = {
      "env-1:settled-mark": { isBot: true, at: "2026-12-08T00:00:00.000Z" },
      "env-1:still-pending": { isBot: true, at: "2026-12-08T00:00:00.000Z" },
      "env-1:expired": { isBot: false, at: "2026-10-01T00:00:00.000Z" },
    };
    const pruned = prunePendingBotAssignments({
      pending,
      tagsByThreadKey: new Map([
        ["env-1:settled-mark", ["bot"]],
        ["env-1:still-pending", ["ops"]],
        ["env-1:expired", ["bot"]],
      ]),
      nowMs: Date.parse("2026-12-08T01:00:00.000Z"),
      maxAgeMs: 7 * 24 * 60 * 60 * 1000,
    });
    expect(Object.keys(pruned)).toEqual(["env-1:still-pending"]);
  });

  it("reads state stored before bots had an order, and drops an unmarked bot's place", () => {
    const stored = decodeLocalSidebarBotsState('{"version":1,"collapsed":true,"pending":{}}');
    expect(stored.collapsed).toBe(true);
    expect(stored.order).toBeUndefined();

    const placed = setLocalBotOrder(stored, { "env-1:a": "g", "env-1:b": "n" });
    const at = "2026-12-08T00:00:00.000Z";
    expect(decodeLocalSidebarBotsState(JSON.stringify(placed)).order).toEqual({
      "env-1:a": "g",
      "env-1:b": "n",
    });
    expect(setPendingBotAssignments(placed, ["env-1:a"], false, at).order).toEqual({
      "env-1:b": "n",
    });
    expect(setPendingBotAssignments(placed, ["env-1:a"], true, at).order).toEqual(placed.order);
  });

  it("partitions Bots Status mode with cooldown, latching, and dismiss-on-collapse", () => {
    const nowMs = Date.parse("2026-12-08T12:00:00.000Z");
    const workingBot = makeBot("working", {
      runtime: { status: "running" } as TestBotThread["runtime"],
    });
    const recentBot = makeBot("recent", {
      lastVisitedAt: "2026-12-08T11:50:00.000Z",
    });
    const quietBot = makeBot("quiet", {
      lastVisitedAt: "2026-12-08T09:00:00.000Z",
    });

    const collapsed = partitionBotStatusThreads({
      members: [workingBot, recentBot, quietBot],
      getKey: (bot) => bot.id,
      routeThreadKey: null,
      expanded: false,
      nowMs,
    });
    expect(collapsed.visibleThreads.map((bot) => bot.id)).toEqual(["working", "recent"]);
    expect(collapsed.quietThreads.map((bot) => bot.id)).toEqual(["quiet"]);

    // Latched rows stay visible while Active list is unchanged, then release when Active shifts past cooldown.
    const retention: BotsStatusRetentionState = {
      activeListKey: "active-1",
      retainedUntilByKey: new Map([["recent", nowMs + 1000]]),
    };
    expect(
      resolveRetainedBotThreads({
        retention,
        activeListKey: "active-1",
        nowMs: nowMs + BOTS_STATUS_COOLDOWN_MS,
      })?.has("recent"),
    ).toBe(true);
    expect(
      resolveRetainedBotThreads({
        retention,
        activeListKey: "active-2",
        nowMs: nowMs + BOTS_STATUS_COOLDOWN_MS,
      }),
    ).toBeUndefined();

    // Dismissing on collapse immediately hides read/cooldown bots until a newer interaction.
    const dismissed = partitionBotStatusThreads({
      members: [workingBot, recentBot, quietBot],
      getKey: (bot) => bot.id,
      routeThreadKey: "recent",
      expanded: false,
      nowMs,
      dismissedAtMs: nowMs,
      dismissedRouteThreadKey: "recent",
    });
    expect(dismissed.visibleThreads.map((bot) => bot.id)).toEqual(["working"]);

    // Expanding shows all bots in stable order.
    const expanded = partitionBotStatusThreads({
      members: [workingBot, recentBot, quietBot],
      getKey: (bot) => bot.id,
      routeThreadKey: null,
      expanded: true,
      nowMs,
    });
    expect(expanded.visibleThreads.map((bot) => bot.id)).toEqual(["working", "recent", "quiet"]);
    expect(expanded.quietThreads).toEqual([]);
  });

  it("fits 32px bot avatars with 4px gaps in the space left by the controls", () => {
    expect(computeBotsFacepileSlotCapacity(140)).toBe(4);
    expect(computeBotsFacepileSlotCapacity(175)).toBe(4);
    expect(computeBotsFacepileSlotCapacity(176)).toBe(5);
    expect(computeBotsFacepileSlotCapacity(212)).toBe(6);
  });

  it("exposes only Mark/Unmark as bot in thread action menus (no custom group items)", () => {
    const baseState = {
      canOperate: true,
      branch: null,
      projectFilter: null,
      isPinned: false,
      isSettled: false,
      autoSettleEnabled: true,
      isSnoozed: false,
      canSnoozeNow: true,
      isRegeneratingTitle: false,
      isRunning: false,
      hasCompletedRun: true,
      supports: {
        settlement: true,
        autoSettleOptOut: true,
        snooze: true,
        pinning: true,
        titleRegeneration: true,
      },
      snoozePresets: [],
    };
    const nonBotItems = buildThreadActionMenuItems({ ...baseState, isBot: false });
    expect(nonBotItems.find((item) => item.id === "bot:toggle")?.label).toBe("Mark as bot");
    expect(nonBotItems.some((item) => String(item.id).startsWith("group"))).toBe(false);

    const botItems = buildThreadActionMenuItems({ ...baseState, isBot: true });
    expect(botItems.find((item) => item.id === "bot:toggle")?.label).toBe("Unmark as bot");
    expect(threadActionRequiresOperate("bot:toggle")).toBe(false);

    const firstBot = buildSidebarThreadMenuItems({
      ...baseState,
      grouped: false,
      confirmsDelete: true,
      canOperate: false,
      isBot: true,
      botPlace: { first: true, last: false },
    });
    // Moving someone else's bot changes only this device.
    expect(firstBot.find((item) => item.id === "bot:up")?.disabled).toBe(true);
    expect(firstBot.find((item) => item.id === "bot:down")?.disabled).toBe(false);
  });

  it("resolves per-bot status dots", () => {
    const working = makeBot("working", {
      runtime: { status: "running" } as TestBotThread["runtime"],
    });
    const unread = makeBot("unread", {
      latestRun: {
        status: "completed",
        completedAt: "2026-12-08T12:00:00.000Z",
      } as TestBotThread["latestRun"],
      lastVisitedAt: "2026-12-08T11:00:00.000Z",
    });
    const failed = makeBot("failed", {
      runtime: { status: "failed" } as TestBotThread["runtime"],
      latestRun: {
        status: "failed",
        completedAt: "2026-12-08T12:00:00.000Z",
      } as TestBotThread["latestRun"],
      lastVisitedAt: "2026-12-08T11:00:00.000Z",
    });
    const inputNeeded = makeBot("input", { hasPendingUserInput: true });
    const quiet = makeBot("quiet");

    expect(resolveBotStatusDot(working)).toBe("working");
    expect(resolveBotStatusDot(unread)).toBe("unread");
    expect(resolveBotStatusDot(failed)).toBe("failed");
    expect(resolveBotStatusDot(inputNeeded)).toBe("input");
    expect(resolveBotStatusDot(makeBot("approval", { hasPendingApprovals: true }))).toBe(
      "attention",
    );
    expect(resolveBotStatusDot(quiet)).toBeNull();
    const idle = { status: "idle" } as TestBotThread["runtime"];
    expect(resolveBotStatusDot(makeBot("waiting", { runtime: idle }))).toBe("waiting");
  });

  it("selects cross-project desktop activity and standing bot threads", () => {
    const envId = "env-1" as EnvironmentId;
    const now = "2026-12-09T12:00:00.000Z";
    const shell = (
      id: string,
      overrides: Partial<EnvironmentThreadShell> = {},
    ): EnvironmentThreadShell =>
      ({
        id,
        environmentId: envId,
        projectId: "proj-a",
        title: id,
        archivedAt: null,
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
        pinnedAt: null,
        settledOverride: null,
        snoozedAt: null,
        snoozedUntil: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          sideChat: false,
          workflowStep: false,
        },
        handoff: null,
        runtime: null,
        latestRun: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        pendingGuestMessageCount: 0,
        lastVisitedAt: null,
        source: null,
        ...overrides,
      }) as unknown as EnvironmentThreadShell;

    const threads = [
      shell("run-proj-a", {
        projectId: "proj-a" as EnvironmentThreadShell["projectId"],
        runtime: {
          status: "running",
          updatedAt: "2026-12-09T11:55:00.000Z",
        } as EnvironmentThreadShell["runtime"],
        latestRun: {
          requestedAt: "2026-12-09T11:55:00.000Z",
          startedAt: "2026-12-09T11:55:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      shell("run-proj-b-bot", {
        projectId: "proj-b" as EnvironmentThreadShell["projectId"],
        createdAt: "2026-12-02T00:00:00.000Z",
        runtime: {
          status: "running",
          updatedAt: "2026-12-09T11:58:00.000Z",
        } as EnvironmentThreadShell["runtime"],
        latestRun: {
          requestedAt: "2026-12-09T11:58:00.000Z",
          startedAt: "2026-12-09T11:58:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      shell("run-archived", {
        archivedAt: "2026-12-09T10:00:00.000Z",
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      shell("run-settled", {
        settledOverride: "settled",
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      shell("run-snoozed", {
        snoozedAt: "2026-12-09T11:00:00.000Z",
        snoozedUntil: "2026-12-09T14:00:00.000Z",
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      shell("quiet-bot", {
        projectId: "proj-a" as EnvironmentThreadShell["projectId"],
        createdAt: "2026-12-01T00:00:00.000Z",
      }),
      shell("pinned-bot", {
        pinnedAt: "2026-12-09T08:00:00.000Z",
      }),
    ];

    const serverConfigs = new Set<EnvironmentId>([envId]);
    const running = selectDesktopActivity({ threads, serverConfigs, now });
    expect(running.threads.map((thread) => thread.id)).toEqual(["run-proj-b-bot", "run-proj-a"]);
    const activity = selectDesktopActivity({
      threads: [
        ...threads,
        shell("extra", { runtime: { status: "running" } as EnvironmentThreadShell["runtime"] }),
        shell("waiting", { runtime: { status: "idle" } as EnvironmentThreadShell["runtime"] }),
        shell("approval", { hasPendingApprovals: true }),
        shell("question", { hasPendingUserInput: true }),
        shell("failed", {
          runtime: { status: "failed" } as EnvironmentThreadShell["runtime"],
          latestRun: { status: "failed", completedAt: now } as EnvironmentThreadShell["latestRun"],
          lastVisitedAt: "2026-12-08T00:00:00.000Z",
        }),
        ...["first", "second"].map((id) =>
          shell(id, {
            latestRun: {
              status: "completed",
              completedAt: now,
            } as EnvironmentThreadShell["latestRun"],
            lastVisitedAt: "2026-12-08T00:00:00.000Z",
          }),
        ),
      ],
      serverConfigs,
      now,
    });
    expect(activity.ticks.map((tick) => tick.status)).toEqual([
      "input",
      "attention",
      "failed",
      "working",
      "working",
      "unread",
    ]);
    expect(activity.ticks[0]?.key).toBe("env-1:question");
    expect(activity.threads).toHaveLength(9);
    expect(activity.groups.waiting.map((thread) => thread.id)).toEqual(["waiting"]);
    expect(activity.groups.unread).toHaveLength(2);

    const botThreadKeys = new Set(["env-1:run-proj-b-bot", "env-1:quiet-bot", "env-1:pinned-bot"]);
    const bots = selectDesktopBotThreads({
      threads,
      botThreadKeys,
      serverConfigs,
      now,
      orderKeyOf: () => null,
    });
    expect(bots.map((thread) => thread.id)).toEqual(["quiet-bot", "run-proj-b-bot"]);
    const placed = selectDesktopBotThreads({
      threads,
      botThreadKeys,
      serverConfigs,
      now,
      orderKeyOf: (thread) => (thread.id === "run-proj-b-bot" ? "n" : null),
    });
    expect(placed.map((thread) => thread.id)).toEqual(["run-proj-b-bot", "quiet-bot"]);
  });
});
