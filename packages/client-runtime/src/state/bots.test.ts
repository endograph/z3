import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isBotOrderKey } from "@t3tools/contracts/botThreads";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_ACTIVE_WINDOW_MS,
  type BotOrderThread,
  botOrderTimeMs,
  createBotMovePlanner,
  createBotOrderKeyOf,
  layoutBotRow,
  partitionBotThreads,
  sortBotThreads,
} from "./bots.ts";
import type { EnvironmentThreadShell } from "./models.ts";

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
  sortBotThreads(threads, now, () => null).map((thread) => thread.id);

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

describe("partitionBotThreads", () => {
  it("keeps a bot that a captain took over, here or from another machine", () => {
    const listed = { relationshipToParent: "root", parentThreadId: null };
    const child = { relationshipToParent: "subagent", parentThreadId: "captain" };
    const thread = (id: string, fields: object = {}) =>
      ({
        ...bot(id, DAY),
        archivedAt: null,
        pinnedAt: null,
        lineage: listed,
        source: { tags: ["bot"], lineage: listed, creationSource: "web" },
        ...fields,
      }) as unknown as EnvironmentThreadShell;
    const taken = { lineage: child, source: { tags: ["bot"], lineage: child } };
    const { bots } = partitionBotThreads({
      threads: [
        thread("own"),
        thread("taken", taken),
        thread("taken-and-pinned", { ...taken, pinnedAt: ago(DAY) }),
        thread("taken-from-afar", {
          delegatedFrom: { environmentId: "env-2", threadId: "captain", claimId: "claim" },
        }),
        thread("captain", { captain: { promotedAt: ago(DAY) }, source: { tags: [] } }),
        thread("provider-agent", {
          lineage: child,
          source: { tags: ["bot"], lineage: child, creationSource: "provider" },
        }),
        thread("archived", { ...taken, archivedAt: ago(DAY) }),
      ],
      now: ago(0),
      environmentId: null,
    });
    expect(bots.map(({ id }) => id)).toEqual([
      "own",
      "taken",
      "taken-and-pinned",
      "taken-from-afar",
    ]);
  });
});

describe("placed bots", () => {
  const bots = ["a", "b", "c", "d"].map((id, i) => bot(id, (9 - i) * DAY));
  const mine = () => false;

  /** Moves bots as a client does: each plan's keys are saved before the next one. */
  function arrange(threads: BotOrderThread[], local: Record<string, string> = {}, now = NOW) {
    const keyOf = () => createBotOrderKeyOf(local, mine);
    const ids = () => sortBotThreads(threads, now, keyOf()).map((thread) => thread.id as string);
    return {
      ids,
      keys: () => local,
      move: (id: string, target: string, placement: "before" | "after") => {
        const placed = createBotMovePlanner({
          ordered: sortBotThreads(threads, now, keyOf()),
          orderKeyOf: keyOf(),
        })(`env-1:${id}`, { targetId: `env-1:${target}`, placement });
        local = { ...local, ...Object.fromEntries(placed ?? []) };
        return placed && [...placed.keys()].map((key) => key.slice("env-1:".length));
      },
    };
  }

  it("fixes the whole order on the first move and then writes only the moved bot", () => {
    const list = arrange(bots);
    expect(list.move("d", "b", "before")?.toSorted()).toEqual(["a", "b", "c", "d"]);
    expect(list.ids()).toEqual(["a", "d", "b", "c"]);
    expect(list.move("a", "c", "after")).toEqual(["a"]);
    expect(list.move("c", "d", "before")).toEqual(["c"]);
    expect(list.ids()).toEqual(["c", "d", "b", "a"]);
    expect(list.move("c", "d", "before")).toBeNull();
  });

  it("keeps a placed bot's place when unused, and lists unplaced ones after it", () => {
    const later = NOW + 400 * DAY;
    const threads = [...bots, bot("new", -399 * DAY), bot("idle", -300 * DAY)];
    const list = arrange(threads, { "env-1:c": "f", "env-1:a": "n" }, later);
    expect(list.ids()).toEqual(["c", "a", "new", "idle", "d", "b"]);
    // Bots that come before the moved one need a place too. The others already follow.
    expect(list.move("a", "idle", "after")).toEqual(["new", "idle", "a"]);
    expect(list.ids()).toEqual(["c", "new", "idle", "a", "d", "b"]);
    expect(list.move("b", "d", "before")).toEqual(["b"]);
    expect(list.ids()).toEqual(["c", "new", "idle", "a", "b", "d"]);
  });

  it("splits equal keys, and spreads all of them once one no longer fits a tag", () => {
    const tied = arrange(bots, { "env-1:a": "n", "env-1:b": "n", "env-1:c": "n", "env-1:d": "t" });
    tied.move("d", "b", "before");
    expect(tied.ids()).toEqual(["a", "d", "b", "c"]);

    const list = arrange(bots);
    list.move("d", "a", "before");
    for (let i = 0; i < 400; i++) {
      const [first, second, third] = list.ids();
      list.move(third!, second!, "before");
      expect(list.ids().slice(0, 3)).toEqual([first, third, second]);
    }
    expect(Object.values(list.keys()).every(isBotOrderKey)).toBe(true);
  });

  it("prefers this device's place and ignores the one another person saved", () => {
    const tagged = (id: string, key: string) =>
      bot(id, DAY, {
        source: { tags: ["bot", `bot-order:${key}`] },
      } as unknown as Partial<BotOrderThread>);
    const orderKeyOf = createBotOrderKeyOf(
      { "env-1:own": "t", "env-1:kept": "c", "env-1:corrupt": "?" },
      (thread) => thread.id !== "own" && thread.id !== "corrupt",
    );
    expect(
      [tagged("own", "b"), tagged("kept", "z"), tagged("theirs", "b"), tagged("corrupt", "m")].map(
        orderKeyOf,
      ),
    ).toEqual(["t", "c", null, "m"]);
  });
});

describe("layoutBotRow", () => {
  it("fits faces beside the button, which grows with its count", () => {
    const phone = { width: 370, faceSize: 34, gap: 14, toggleGap: 6 };
    expect(layoutBotRow(7, phone)).toEqual({ visibleCount: 7, overflowCount: 0 });
    expect(layoutBotRow(9, phone)).toEqual({ visibleCount: 7, overflowCount: 2 });
    expect(layoutBotRow(20, phone)).toEqual({ visibleCount: 6, overflowCount: 14 });
  });
});
