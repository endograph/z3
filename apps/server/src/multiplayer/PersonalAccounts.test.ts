import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import { runAs } from "./CurrentPerson.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import * as PersonalAccounts from "./PersonalAccounts.ts";

const codex = ProviderInstanceId.make("codex");
const bob = MemberId.make("bob");

/** Stands for any service that holds an account: it answers with what it was built with. */
class Holder extends Context.Service<
  Holder,
  {
    readonly config: Effect.Effect<Record<string, unknown>>;
    readonly home: () => Stream.Stream<unknown>;
  }
>()("t3/multiplayer/PersonalAccounts.test/Holder") {}

const layerHolder = Layer.effect(
  Holder,
  Effect.gen(function* () {
    const settings = yield* Settings.ServerSettingsService;
    const { providerInstances } = yield* settings.getSettings.pipe(Effect.orDie);
    const config = providerInstances[codex]?.config as Record<string, unknown>;
    return Holder.of({
      home: () => Stream.make(config.homePath),
      config: Effect.succeed({
        ...config,
        others: Object.values(providerInstances).filter(
          ({ driver, enabled }) => driver === "copilot" && enabled !== false,
        ).length,
      }),
    });
  }),
);

const layerTest = (isShared: boolean) => {
  const layerDatabase = isShared
    ? Layer.effectDiscard(Effect.flatMap(SqlClient.SqlClient, MultiplayerStore.recordShared)).pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
      )
    : SqlitePersistence.layerMemory;
  const layerBase = Layer.mergeAll(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "personal-accounts-" }),
    Settings.ServerSettingsService.layerTest({
      providerInstances: {
        [codex]: {
          driver: ProviderDriverKind.make("codex"),
          environment: [{ name: "OPENAI_API_KEY", value: "everyone", sensitive: false }],
          config: { homePath: "/common", customModels: ["ours"] },
        },
        [ProviderInstanceId.make("copilot")]: { driver: ProviderDriverKind.make("copilot") },
      },
    }),
    MultiplayerStore.layer.pipe(
      Layer.provide(ProjectionStore.layer.pipe(Layer.provide(layerDatabase))),
      Layer.provide(layerDatabase),
    ),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  return PersonalAccounts.perPerson(layerHolder, (route) =>
    route(Holder, ({ effect, stream }) => ({
      config: effect((s) => s.config),
      home: () => stream((s) => s.home()),
    })),
  ).pipe(Layer.provideMerge(PersonalAccounts.layer), Layer.provideMerge(layerBase));
};

it.effect("never lets a person's work reach another account", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const accounts = yield* PersonalAccounts.PersonalAccounts;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const holder = yield* Holder;
    yield* store.saveMember({ id: bob, name: "Bob", removed: false });
    const as = (id: MemberId) => holder.config.pipe(runAs({ id, name: id }));
    const of = (id: string) => ({
      homePath: `${stateDir}/accounts/${id}/codex`,
      customModels: ["ours"],
      others: 0,
    });

    expect(yield* Effect.all([as(OWNER_MEMBER_ID), as(bob)], { concurrency: 2 })).toEqual([
      of(OWNER_MEMBER_ID),
      of(bob),
    ]);
    expect(yield* holder.config).toEqual(of("nobody"));
    const homes = Stream.runCollect(holder.home());
    expect(yield* homes.pipe(runAs({ id: bob, name: "Bob" }))).toEqual([of(bob).homePath]);
    expect(yield* homes).toEqual([of("nobody").homePath]);

    yield* store.saveMember({ id: bob, name: "Bob", removed: true });
    yield* accounts.remove(bob);
    expect(yield* as(bob)).toEqual(of("nobody"));
    expect(yield* fs.exists(`${stateDir}/accounts/bob`)).toBe(false);
    expect(yield* as(OWNER_MEMBER_ID)).toEqual(of(OWNER_MEMBER_ID));
  }).pipe(Effect.provide(layerTest(true))),
);

it.effect("changes nothing in a personal environment", () =>
  Effect.gen(function* () {
    const holder = yield* Holder;
    expect(yield* holder.config).toEqual({
      homePath: "/common",
      customModels: ["ours"],
      others: 1,
    });
  }).pipe(Effect.provide(layerTest(false))),
);
