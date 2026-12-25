import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_ACTIVE_WINDOW_MS,
  type BotOrderThread,
  botOrderTimeMs,
  layoutBotRow,
  sortBotThreads,
} from "./bots.ts";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW - ms));

function bot(id: string, createdAgo: number, overrides: Partial<BotOrderThread> = {}) {
  return {
    environmentId: EnvironmentId.make("env-1"),
    id: ThreadId.make(id),
    createdAt: ago(createdAgo),
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...overrides,
  } as BotOrderThread;
}
const usedAgo = (ms: number): Partial<BotOrderThread> => ({ latestUserMessageAt: ago(ms) });
const order = (threads: BotOrderThread[], now = NOW) =>
  sortBotThreads(threads, now).map((thread) => thread.id);

describe("sortBotThreads", () => {
  it("keeps active bots oldest-first however recently each was used", () => {
    expect(
      order([
        bot("new", 1 * DAY),
        bot("old", 90 * DAY, usedAgo(20 * DAY)),
        bot("mid", 40 * DAY, usedAgo(1 * DAY)),
      ]),
    ).toEqual(["old", "mid", "new"]);
  });

  it("demotes a bot only once 32 days have fully passed, and re-sorts at that moment", () => {
    const threads = [bot("edge", 200 * DAY, usedAgo(BOT_ACTIVE_WINDOW_MS)), bot("new", 1 * DAY)];
    expect(order(threads)).toEqual(["edge", "new"]);
    expect(order(threads, NOW + 1)).toEqual(["new", "edge"]);
    expect(botOrderTimeMs(threads, NOW)).toBe(0);
    expect(botOrderTimeMs(threads, NOW + DAY)).toBe(NOW + 1);
  });

  it("puts inactive bots last by latest use, ties in the stable order", () => {
    expect(
      order([
        bot("never-used", 60 * DAY),
        bot("tie-newer", 90 * DAY, usedAgo(50 * DAY)),
        bot("tie-older", 100 * DAY, usedAgo(50 * DAY)),
        bot("active", 1 * DAY),
        bot("latest", 200 * DAY, usedAgo(33 * DAY)),
      ]),
    ).toEqual(["active", "latest", "tie-older", "tie-newer", "never-used"]);
  });

  it("counts a scheduled run, a running bot and an open question, even offline", () => {
    const old = usedAgo(100 * DAY);
    expect(
      order([
        bot("idle", 400 * DAY, old),
        bot("scheduled", 300 * DAY, {
          ...old,
          latestRun: { requestedAt: ago(31 * DAY) } as BotOrderThread["latestRun"],
        }),
        bot("running", 200 * DAY, {
          ...old,
          runtime: { status: "running" } as BotOrderThread["runtime"],
          connectionPhase: "offline",
        }),
        bot("asking", 150 * DAY, { ...old, hasPendingUserInput: true }),
      ]),
    ).toEqual(["scheduled", "running", "asking", "idle"]);
  });

  it("ignores changes that only touch the thread", () => {
    const renamed = { ...bot("renamed", 90 * DAY), updatedAt: ago(0), lastVisitedAt: ago(0) };
    expect(order([renamed, bot("new", 1 * DAY)])).toEqual(["new", "renamed"]);
  });
});

describe("layoutBotRow", () => {
  it("wraps once, then counts what two rows can't hold in the last slot", () => {
    expect(layoutBotRow(4, 4)).toEqual({ rows: 1, visibleCount: 4, overflowCount: 0 });
    expect(layoutBotRow(5, 4)).toEqual({ rows: 2, visibleCount: 5, overflowCount: 0 });
    expect(layoutBotRow(8, 4)).toEqual({ rows: 2, visibleCount: 8, overflowCount: 0 });
    expect(layoutBotRow(9, 4)).toEqual({ rows: 2, visibleCount: 7, overflowCount: 2 });
  });
});
