import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelUpgradeAnswer } from "@t3tools/contracts/multiplayer";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createModelUpgrades,
  mergeAnswers,
  modelUpgradeCopy,
  type ModelUpgradesOptions,
  planModelUpgrade,
  type UpgradableEnvironment,
} from "./modelUpgrades.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const studio = EnvironmentId.make("studio");
const laptop = EnvironmentId.make("laptop");
const NEW = "claude-opus-5-7";

const named = (slug: string) => ({
  slug,
  name: `Claude Opus ${slug.slice("claude-opus-".length).replace("-", ".")}`,
});
const provider = (models: ReadonlyArray<string>, needUpdate: ReadonlyArray<string> = []) =>
  ({
    instanceId: claude,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    models: models.map((slug) => ({ ...named(slug), isCustom: false, capabilities: null })),
    updateRequiredModels: needUpdate.map((slug) => ({ ...named(slug), minVersion: "2.1.2" })),
  }) as unknown as ServerProvider;
const current = provider(["claude-opus-5-5", "claude-opus-5-6", NEW]);
const behind = provider(["claude-opus-5-6"], [NEW]);

type Connected = NonNullable<UpgradableEnvironment["connected"]>;
type Thread = Connected["threads"][number];
const thread = (model: string, overrides: Partial<Thread> = {}): Thread => ({
  modelSelection: { instanceId: claude, model },
  lineage: {
    rootThreadId: ThreadId.make("root"),
    parentThreadId: null,
    relationshipToParent: null,
  },
  archivedAt: null,
  deletedAt: null,
  settledAt: null,
  settledOverride: null,
  ...overrides,
});
const environment = (
  environmentId: EnvironmentId,
  connected: Partial<Connected> = {},
): UpgradableEnvironment => ({
  environmentId,
  label: environmentId,
  connected: {
    answers: [],
    commons: null,
    alwaysOn: undefined,
    providers: [current],
    settings: DEFAULT_SERVER_SETTINGS,
    threads: [thread("claude-opus-5-6")],
    ...connected,
  },
});

describe("planModelUpgrade", () => {
  it("counts open threads and chosen defaults of older versions across environments", () => {
    const offer = planModelUpgrade(
      [
        environment(studio, {
          threads: [
            thread("claude-opus-5-6"),
            thread("claude-opus-5-5"),
            thread(NEW),
            thread("claude-opus-5-6", { settledOverride: "settled" }),
            thread("claude-opus-5-6", {
              lineage: { ...thread(NEW).lineage, relationshipToParent: "subagent" },
            }),
          ],
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            defaultModelSelection: { instanceId: claude, model: "claude-opus-5-6" },
          },
        }),
        environment(laptop, { providers: [behind] }),
      ],
      [],
    );
    expect(offer).toMatchObject({ model: NEW, threads: 3, defaults: 1 });
    expect(modelUpgradeCopy(offer!, mSource, "en")).toMatchObject({
      title: "Opus 5.7 is available",
      message:
        "Move 3 threads and your default from Opus 5.6 and older?\n\nClaude Code will be updated first on laptop.",
    });
  });

  it("asks once per version: a later version asks again, an earlier one never", () => {
    const environments = [environment(studio)];
    const plan = (...answers: ModelUpgradeAnswer[]) => planModelUpgrade(environments, answers);
    expect(plan({ model: "claude-opus-5-6", accepted: true })?.model).toBe(NEW);
    expect(plan({ model: NEW, accepted: false })).toBeNull();
    expect(plan({ model: "claude-opus-5-8", accepted: false })).toBeNull();
    expect(plan({ model: "claude-sonnet-5-8", accepted: false })?.model).toBe(NEW);
  });

  it("has nothing to offer when nothing older is open or the account lacks the model", () => {
    expect(planModelUpgrade([environment(studio, { threads: [thread(NEW)] })], [])).toBeNull();
    expect(
      planModelUpgrade([environment(studio, { providers: [provider(["claude-opus-5-6"])] })], []),
    ).toBeNull();
  });

  it("leaves out what a server from before this cannot move, and names late environments", () => {
    const offer = planModelUpgrade(
      [environment(studio), environment(laptop, { answers: null }), { ...away, label: "Away" }],
      [],
    );
    expect(offer).toMatchObject({ threads: 1, host: { environmentId: studio } });
    expect(offer?.environments.map(({ state }) => state)).toEqual([
      "ready",
      "old-server",
      "offline",
    ]);
    expect(planModelUpgrade([environment(laptop, { answers: null })], [])).toBeNull();
  });

  it("does not count defaults of a commons someone else owns, and prefers an own host", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: { instanceId: claude, model: "claude-opus-5-6" },
    };
    const threads = [thread("claude-opus-5-6"), thread("claude-opus-5-6")];
    expect(
      planModelUpgrade(
        [environment(laptop, { commons: "member", settings, threads }), environment(studio)],
        [],
      ),
    ).toMatchObject({ threads: 3, defaults: 0, host: { environmentId: studio } });
  });
});

const away: UpgradableEnvironment = {
  environmentId: EnvironmentId.make("away"),
  label: "away",
  connected: null,
};

it("a yes on any device outweighs a no", () => {
  const no = [{ model: NEW, accepted: false }];
  const yes = [{ model: NEW, accepted: true }];
  expect(mergeAnswers([no, yes, no])).toEqual(yes);
});

describe("createModelUpgrades", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setUp(saved: string | null = null) {
    const connectedAtom = Atom.make<ReadonlyArray<EnvironmentId>>([studio]);
    const answers = {
      [studio]: Atom.make<ReadonlyArray<ModelUpgradeAnswer>>([]),
      [laptop]: Atom.make<ReadonlyArray<ModelUpgradeAnswer>>([]),
    } as Record<EnvironmentId, Atom.Writable<ReadonlyArray<ModelUpgradeAnswer>>>;
    const registry = AtomRegistry.make();
    const started: Array<{ environmentId: EnvironmentId; model: string | undefined }> = [];
    const moved: Array<string | undefined> = [];
    const storage = { json: saved };
    const configAtom = Atom.make({
      environment: { label: "Studio", capabilities: { multiplayer: true } },
      providers: [current],
      settings: DEFAULT_SERVER_SETTINGS,
    } as unknown as ServerConfig);
    const snapshotAtom: ReturnType<ModelUpgradesOptions["snapshotAtom"]> = Atom.make(() => ({
      threads: [{ id: ThreadId.make("t"), ...thread("claude-opus-5-6") }] as never,
    }));
    const options: ModelUpgradesOptions = {
      read: () => storage.json,
      write: (json) => void (storage.json = json),
      ownEnvironmentIdsAtom: Atom.make([studio, laptop]),
      connectedEnvironmentIdsAtom: connectedAtom,
      identitiesAtom: Atom.make([]),
      configValueAtom: () => configAtom,
      snapshotAtom: () => snapshotAtom,
      multiplayer: {
        stateAtom: () => Atom.make(null),
        modelUpgradesAtom: (id) => answers[id]!,
        run: {
          label: "run",
          run: (registry, { environmentId, input }) =>
            Effect.sync(() => {
              if (input.type !== "modelUpgrade.answer") return;
              const { model, accepted } = input;
              registry.set(
                answers[environmentId]!,
                mergeAnswers([registry.get(answers[environmentId]!), [{ model, accepted }]]),
              );
            }),
        },
      },
      openScratch: {
        label: "scratch",
        run: () => Effect.succeed({ id: ProjectId.make("scratch") }),
      },
      startTurn: {
        label: "start",
        run: (_registry, { environmentId, input }) =>
          Effect.sync(
            () => void started.push({ environmentId, model: input.modelSelection?.model }),
          ),
      },
      randomId: () => "id",
      moveLastUsed: (move) =>
        void moved.push(move({ instanceId: claude, model: "claude-opus-5-6" })?.model),
    };
    const asked: Array<{ signal: AbortSignal; answer: (accepted: boolean | null) => void }> = [];
    const opened = vi.fn();
    const failed = vi.fn();
    const stop = createModelUpgrades(options).start(registry, {
      ask: (_offer, signal) =>
        new Promise((answer) => {
          asked.push({ signal, answer });
        }),
      title: () => "Move",
      started: opened,
      failed,
    });
    return { registry, connectedAtom, answers, asked, started, moved, opened, failed, stop };
  }
  const settle = () => vi.advanceTimersByTimeAsync(10_000);

  it("starts one thread on a yes and tells an environment that was asleep on its return", async () => {
    const test = setUp();
    await settle();
    expect(test.asked).toHaveLength(1);
    test.asked[0]!.answer(true);
    await settle();
    expect(test.failed).not.toHaveBeenCalled();
    expect(test.started).toEqual([{ environmentId: studio, model: NEW }]);
    expect(test.opened).toHaveBeenCalledOnce();
    expect(test.moved).toEqual([NEW]);
    expect(test.registry.get(test.answers[studio]!)).toEqual([{ model: NEW, accepted: true }]);
    expect(test.registry.get(test.answers[laptop]!)).toEqual([]);

    test.registry.set(test.connectedAtom, [studio, laptop]);
    await settle();
    expect(test.registry.get(test.answers[laptop]!)).toEqual([{ model: NEW, accepted: true }]);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(test.asked).toHaveLength(1);
    expect(test.moved).toEqual([NEW]);
    test.stop();
  });

  it("takes the question back when another device answers, and starts nothing", async () => {
    const test = setUp();
    await settle();
    test.registry.set(test.answers[studio]!, [{ model: NEW, accepted: false }]);
    expect(test.asked[0]!.signal.aborted).toBe(true);
    test.asked[0]!.answer(true);
    await settle();
    expect(test.started).toEqual([]);
    expect(test.registry.get(test.answers[studio]!)).toEqual([{ model: NEW, accepted: false }]);
    test.stop();
  });

  it("keeps a no for good, but not a question that closed by itself", async () => {
    const test = setUp();
    await settle();
    test.asked[0]!.answer(null);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(test.asked).toHaveLength(2);
    test.asked[1]!.answer(false);
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(test.asked).toHaveLength(2);
    expect(test.started).toEqual([]);
    expect(test.moved).toEqual([]);
    test.stop();
  });
});
