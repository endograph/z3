import { visibleMobileBots } from "@t3tools/client-runtime/state/thread-activity";
import { workspaceRows, defaultFilter } from "@t3tools/client-runtime/state/thread-workspaces";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  extractInstantThreadPreview,
  mergeLatchedRunningRows,
  threadSummaryStateKey,
} from "../../state/threadStatusSummaryModel";
import { buildBotToggleMenuAction, isBotToggleMenuEvent } from "./bot-menu";
import { partitionBotThreads, resolveBotStatusDot, selectActivityThreads } from "./botThreads";
import {
  computePinnedBotsBarHeight,
  computeStatusRailCurtainMetrics,
  DEFAULT_STATUS_ORB_POSITION,
  resolveStatusOrbBounds,
  resolveStatusOrbCoordinates,
  settleStatusOrbPosition,
  STATUS_ORB_SAFE_MARGIN,
  STATUS_ORB_SIZE,
  visibleBotFaces,
} from "./statusRailMorph";

const ENV = EnvironmentId.make("env-1");
const ENV_OTHER = EnvironmentId.make("env-2");
const PROJECT = ProjectId.make("proj-1");
const NOW = "2026-12-08T12:00:00.000Z";

function makeThread(
  id: string,
  overrides: Partial<Omit<EnvironmentThreadShell, "source">> & {
    readonly tags?: ReadonlyArray<string>;
  } = {},
): EnvironmentThreadShell {
  const { tags = [], ...rest } = overrides;
  return {
    environmentId: ENV,
    id: ThreadId.make(id),
    projectId: PROJECT,
    title: `Thread ${id}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    settledAt: null,
    settledOverride: null,
    unsettledAt: null,
    autoSettleDisabledAt: null,
    lastVisitedAt: "2026-12-01T01:00:00.000Z",
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingGuestMessageCount: 0,
    lineage: { relationshipToParent: "root" },
    source: { tags },
    ...rest,
  } as unknown as EnvironmentThreadShell;
}

describe("mobile bots", () => {
  it("partitions bot and legacy group:bots threads out of the regular list", () => {
    const botA = makeThread("bot-a", {
      createdAt: "2026-12-02T00:00:00.000Z",
      tags: ["bot"],
    });
    const legacyBot = makeThread("bot-legacy", {
      createdAt: "2026-12-01T00:00:00.000Z",
      tags: ["group:bots"],
    });
    const pinnedBot = makeThread("bot-pinned", {
      pinnedAt: "2026-12-05T00:00:00.000Z",
      tags: ["bot"],
    });
    const settledBot = makeThread("bot-settled", {
      settledOverride: "settled",
      tags: ["bot"],
    });
    const otherEnvBot = makeThread("bot-other-env", {
      environmentId: ENV_OTHER,
      tags: ["bot"],
    });
    const regular = makeThread("regular", {
      tags: ["group:alerts"],
    });

    const result = partitionBotThreads({
      threads: [botA, legacyBot, pinnedBot, settledBot, otherEnvBot, regular],
      now: NOW,
      environmentId: ENV,
    });
    for (const empty of [false, true]) {
      const rows = workspaceRows(
        { ...defaultFilter, environments: [ENV], projects: empty ? ["missing"] : [] },
        [botA, otherEnvBot, settledBot, regular],
        new Map(),
        [],
      );
      const partition = partitionBotThreads({ ...rows, now: NOW, environmentId: ENV });
      expect(partition.bots).toEqual([botA, otherEnvBot]);
      expect(partition.nonBots).toEqual(empty ? [] : [settledBot, regular]);
    }
    expect(result.bots.map((t) => t.id)).toEqual(["bot-a", "bot-legacy"]);
    expect(result.nonBots.map((t) => t.id)).toEqual(["bot-pinned", "bot-settled", "regular"]);
  });

  it("selects running threads including bots and ignores settled/snoozed", () => {
    const runningRegular = makeThread("run-regular", {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const runningBot = makeThread("run-bot", {
      tags: ["bot"],
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const settledRunning = makeThread("run-settled", {
      settledOverride: "settled",
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const { threads: running } = selectActivityThreads({
      threads: [runningRegular, runningBot, settledRunning],
      now: NOW,
      environmentId: ENV,
      isWorking: (t) => t.runtime?.status === "running",
    });
    expect(running.map((t) => t.id).sort()).toEqual(["run-bot", "run-regular"]);
  });

  it("lists threads that need the user before running and unread ones", () => {
    const running = { status: "running" } as EnvironmentThreadShell["runtime"];
    const { threads, statuses } = selectActivityThreads({
      threads: [
        makeThread("quiet"),
        makeThread("unread", {
          latestRun: {
            status: "completed",
            completedAt: "2026-12-06T11:00:00.000Z",
          } as EnvironmentThreadShell["latestRun"],
          lastVisitedAt: "2026-12-06T10:00:00.000Z",
        }),
        makeThread("running", { runtime: running }),
        makeThread("waiting", {
          runtime: { status: "idle" } as EnvironmentThreadShell["runtime"],
        }),
        makeThread("approval", { hasPendingApprovals: true, runtime: running }),
        makeThread("question", { hasPendingUserInput: true, runtime: running }),
        makeThread("settled", { hasPendingUserInput: true, settledOverride: "settled" }),
      ],
      now: NOW,
      environmentId: null,
    });
    expect(threads.map((t) => t.id)).toEqual([
      "question",
      "approval",
      "running",
      "waiting",
      "unread",
    ]);
    expect(statuses).toEqual(["input", "attention", "working", "waiting", "unread"]);
  });

  it("resolves bot status dots and modal navigation actions", () => {
    expect(resolveBotStatusDot(makeThread("a", { hasPendingApprovals: true }))).toBe("attention");
    expect(
      resolveBotStatusDot(
        makeThread("b", {
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        }),
      ),
    ).toBe("working");
    expect(resolveBotStatusDot(makeThread("c"))).toBeNull();
  });

  it("builds and recognizes the bot toggle menu action", () => {
    const mark = buildBotToggleMenuAction(false, { mark: "Mark as bot", unmark: "Unmark as bot" });
    const unmark = buildBotToggleMenuAction(true, {
      mark: "Mark as bot",
      unmark: "Unmark as bot",
    });
    expect(mark.title).toBe("Mark as bot");
    expect(unmark.title).toBe("Unmark as bot");
    expect(isBotToggleMenuEvent(mark.id!)).toBe(true);
    expect(isBotToggleMenuEvent("other")).toBe(false);
  });

  it("keeps up to two active bots in saved order", () => {
    const quiet = makeThread("quiet");
    const active = ["first", "second", "third"].map((id) =>
      makeThread(id, { hasPendingApprovals: true }),
    );
    const bots = [quiet, ...active];
    expect(visibleMobileBots([quiet])).toEqual([]);
    expect(visibleMobileBots(bots)).toEqual(active.slice(0, 2));
  });

  it("prioritizes requests and unread results over busy bots in the two previews", () => {
    const busy = ["first", "second"].map((id) =>
      makeThread(id, { runtime: { status: "running" } as EnvironmentThreadShell["runtime"] }),
    );
    const unread = makeThread("unread", {
      latestRun: { status: "completed", completedAt: NOW } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-06T10:00:00.000Z",
    });
    const question = makeThread("question", { hasPendingUserInput: true });
    const bots = [...busy, unread, question];
    expect(visibleMobileBots(bots)).toEqual([question, unread]);
    expect(visibleMobileBots([...busy, question])).toEqual([question, busy[0]]);
  });

  it("computes Bots header dimensions and free global status orb positioning", () => {
    expect(computePinnedBotsBarHeight(30)).toBe(50);
    // Nine bots on a 402pt phone: seven faces and "+2". Without a count, all seven fit too.
    expect(visibleBotFaces(9, 402, 34)).toBe(7);
    expect(visibleBotFaces(7, 402, 34)).toBe(7);
    expect(visibleBotFaces(20, 402, 34)).toBe(6);
    expect(computeStatusRailCurtainMetrics(844, 3).maxCurtainHeight).toBeGreaterThan(150);

    const bounds = resolveStatusOrbBounds({
      windowWidth: 390,
      windowHeight: 844,
      leftInset: 0,
      rightInset: 0,
      topInset: 59,
      bottomInset: 34,
    });
    expect(bounds.minX).toBe(STATUS_ORB_SAFE_MARGIN);
    expect(bounds.maxX).toBe(390 - STATUS_ORB_SAFE_MARGIN - STATUS_ORB_SIZE);

    const resting = resolveStatusOrbCoordinates(DEFAULT_STATUS_ORB_POSITION, bounds);
    expect(resting.x).toBe(bounds.maxX);

    // Free positioning anywhere on screen (no forced edge snap).
    const middle = settleStatusOrbPosition({
      x: 180,
      y: 400,
      velocityX: 0,
      velocityY: 0,
      bounds,
    });
    expect(middle.x).toBe(180);
    expect(middle.y).toBe(400);
    expect(middle.position.xRatio).toBeGreaterThan(0.4);
    expect(middle.position.xRatio).toBeLessThan(0.6);

    // Clamps cleanly inside safe-area bounds even with large fling velocity.
    const clamped = settleStatusOrbPosition({
      x: -50,
      y: 2000,
      velocityX: -2,
      velocityY: 3,
      bounds,
    });
    expect(clamped.x).toBe(bounds.minX);
    expect(clamped.y).toBe(bounds.maxY);

    // Caps 3-row modal height at ~72% of window height for many rows.
    const capped = computeStatusRailCurtainMetrics(844, 12);
    expect(capped.maxCurtainHeight).toBe(Math.round(844 * 0.72));
  });

  it("extracts instant status previews and tracks summary state keys", () => {
    const withGoal = makeThread("goal", {
      goal: { status: "active", objective: "Ship **mobile** modal summaries" },
    } as Partial<EnvironmentThreadShell>);
    expect(extractInstantThreadPreview(withGoal)).toBe("Ship mobile modal summaries");

    const failed = makeThread("fail", {
      runtime: { status: "failed", lastError: "Build exited with code 1" },
    } as Partial<EnvironmentThreadShell>);
    expect(extractInstantThreadPreview(failed)).toBe("Build exited with code 1");

    const withUserPrompt = makeThread("msg", {
      itemCount: 3,
      runningSubagentCount: 1,
    });
    (withUserPrompt as { source: Record<string, unknown> }).source = {
      tags: [],
      latestRunId: "run-1",
      latestVisibleMessage: {
        id: "m-1",
        role: "user",
        text: "<t3_code_instructions>ignored</t3_code_instructions>Upgrade the Z3 modal",
        updatedAt: "2026-12-11T00:00:00.000Z",
      },
    };
    expect(extractInstantThreadPreview(withUserPrompt)).toBe("You: Upgrade the Z3 modal");

    const keyBefore = threadSummaryStateKey(withUserPrompt);
    const updated = { ...withUserPrompt, runningSubagentCount: 2 };
    expect(threadSummaryStateKey(updated)).not.toBe(keyBefore);
  });

  it("latches running threads in place while open and appends newly started runs", () => {
    const finishedA = makeThread("run-a", {
      runtime: { status: "idle" } as EnvironmentThreadShell["runtime"],
    });
    const stillRunningB = makeThread("run-b", {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const newlyStartedC = makeThread("run-c", {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const allThreadsByKey = new Map<string, EnvironmentThreadShell>([
      [`${ENV}:run-a`, finishedA],
      [`${ENV}:run-b`, stillRunningB],
      [`${ENV}:run-c`, newlyStartedC],
    ]);

    const latched = mergeLatchedRunningRows({
      open: true,
      latchedRunningKeys: [`${ENV}:run-a`, `${ENV}:run-b`],
      runningThreads: [stillRunningB, newlyStartedC],
      allThreadsByKey,
    });
    expect(latched.map((t) => t.id)).toEqual(["run-a", "run-b", "run-c"]);

    const whenClosed = mergeLatchedRunningRows({
      open: false,
      latchedRunningKeys: [`${ENV}:run-a`, `${ENV}:run-b`],
      runningThreads: [stillRunningB, newlyStartedC],
      allThreadsByKey,
    });
    expect(whenClosed.map((t) => t.id)).toEqual(["run-b", "run-c"]);
  });
});
