import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId } from "@t3tools/contracts/multiplayer";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { createBotOrder, createStoredBotOrderAtom } from "./botOrder.ts";
import { sortBotThreads } from "./bots.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { MultiplayerState } from "./multiplayer.ts";

const HOME = EnvironmentId.make("home");
const COMMONS = EnvironmentId.make("commons");
const ME = MemberId.make("me");
const THEM = MemberId.make("them");

function bot(environmentId: EnvironmentId, id: string, day: number, tags = ["bot"]) {
  return {
    environmentId,
    id: ThreadId.make(id),
    createdAt: `2026-12-0${day}T00:00:00.000Z`,
    latestUserMessageAt: null,
    latestRun: null,
    runtime: null,
    source: { tags },
  } as unknown as EnvironmentThreadShell;
}

function harness(connected: EnvironmentId[], stored: Record<string, string> = {}) {
  const registry = AtomRegistry.make();
  const saved = [JSON.stringify(stored)];
  const localAtom = createStoredBotOrderAtom({
    read: () => saved.at(-1),
    write: (json) => void saved.push(json),
  });
  const threadsAtom = Atom.make([
    bot(HOME, "a", 1),
    bot(COMMONS, "theirs", 2, ["bot", "bot-order:b"]),
    bot(COMMONS, "mine", 3),
  ]).pipe(Atom.keepAlive);
  const connectedAtom = Atom.make(connected).pipe(Atom.keepAlive);
  const peopleAtom = Atom.make<MultiplayerState["people"] | null>(null).pipe(Atom.keepAlive);
  const writes: string[] = [];
  const accepts = { current: true };
  const people = { me: ME } as MultiplayerState["people"];
  const threads = new Map(
    [[ThreadId.make("theirs"), THEM] as const, [ThreadId.make("mine"), ME] as const].map(
      ([threadId, memberId]) => [threadId, { threadId, memberId }],
    ),
  );
  const order = createBotOrder({
    registry,
    localAtom,
    threadsAtom,
    connectedEnvironmentIdsAtom: connectedAtom,
    sessionStateAtom: () =>
      Atom.make(
        AsyncResult.success({
          authenticated: true,
          scopes: ["orchestration:operate"],
        } as unknown as AuthSessionState),
      ),
    configValueAtom: (id) =>
      Atom.make({ environment: { capabilities: { multiplayer: id === COMMONS } } }),
    peopleAtom: () => peopleAtom,
    sharedEnvironmentsAtom: Atom.make(
      new Map([[COMMONS, { people, threads } as unknown as MultiplayerState]]),
    ),
    invitedEnvironmentsAtom: Atom.make(new Set<EnvironmentId>()),
    setTag: {
      label: "set-tag",
      run: (_registry, { environmentId, input }) =>
        Effect.suspend(() => {
          writes.push(`${input.tagged ? "+" : "-"}${input.threadId} ${input.tag.split(":")[0]}`);
          if (!accepts.current) return Effect.fail("refused");
          registry.update(threadsAtom, (rows) =>
            rows.map((row) => {
              if (row.environmentId !== environmentId || row.id !== input.threadId) return row;
              const tags = (row.source.tags ?? []).filter((tag) => tag !== input.tag);
              return {
                ...row,
                source: { ...row.source, tags: input.tagged ? [...tags, input.tag] : tags },
              };
            }),
          );
          return Effect.void;
        }),
    },
  });
  const list = () =>
    sortBotThreads(registry.get(threadsAtom), 0, registry.get(order.orderKeyOfAtom));
  return {
    registry,
    order,
    writes,
    accepts,
    connect: () => registry.set(connectedAtom, [HOME, COMMONS]),
    learnPeople: () => registry.set(peopleAtom, people),
    edit: (change: (rows: EnvironmentThreadShell[]) => EnvironmentThreadShell[]) =>
      registry.update(threadsAtom, change),
    ids: () => list().map((thread) => thread.id as string),
    first: (key: string) => order.move(list(), key, "up"),
    waiting: () => Object.keys(registry.get(localAtom)).toSorted(),
  };
}

describe("createBotOrder", () => {
  it("shows a move at once and sends it as each environment can take it", async () => {
    const h = harness([HOME]);
    const stop = h.order.start();
    expect(h.ids()).toEqual(["a", "theirs", "mine"]);
    h.first("commons:mine");
    expect(h.ids()).toEqual(["a", "mine", "theirs"]);
    await vi.waitFor(() => expect(h.waiting()).toEqual(["commons:mine", "commons:theirs"]));
    expect(h.writes).toEqual(["+a bot-order"]);

    // Connected, but not yet known whose threads these are.
    h.connect();
    expect(h.writes).toHaveLength(1);
    h.learnPeople();
    // Another person's bot is never written; its place stays on this device.
    await vi.waitFor(() => expect(h.waiting()).toEqual(["commons:theirs"]));
    expect(h.writes).toEqual(["+a bot-order", "+mine bot-order"]);

    h.first("commons:mine");
    expect(h.ids()).toEqual(["mine", "a", "theirs"]);
    await vi.waitFor(() => expect(h.waiting()).toEqual(["commons:theirs"]));
    expect(h.writes.slice(2)).toEqual(["+mine bot-order", "-mine bot-order"]);
    stop();
  });

  it("keeps a refused move, sends a newer one at once, and drops the place of a former bot", async () => {
    const h = harness([HOME]);
    const stop = h.order.start();
    h.accepts.current = false;
    h.first("commons:theirs");
    await vi.waitFor(() => expect(h.writes).toHaveLength(1));
    expect(h.ids()).toEqual(["theirs", "a", "mine"]);
    h.edit((rows) => [...rows]);
    expect(h.writes).toHaveLength(1);

    h.accepts.current = true;
    h.first("home:a");
    await vi.waitFor(() => expect(h.waiting()).not.toContain("home:a"));
    expect(h.ids()).toEqual(["a", "theirs", "mine"]);

    h.edit((rows) =>
      rows.map((row) =>
        row.id === "mine" ? { ...row, source: { ...row.source, tags: [] } } : row,
      ),
    );
    expect(h.waiting()).toEqual(["commons:theirs"]);
    stop();
  });

  it("never sends a stored place that is not an order key", () => {
    const h = harness([HOME], { "home:a": "A1" });
    h.edit((rows) =>
      rows.map((row) => (row.id === "a" ? bot(HOME, "a", 1, ["bot", "bot-order:m"]) : row)),
    );
    const stop = h.order.start();
    expect(h.writes).toEqual([]);
    expect(h.waiting()).toEqual([]);
    stop();
  });
});
