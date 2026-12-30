import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { isCommons } from "./isCommons.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { parsePublicUrl } from "./publicUrl.ts";
import { startShared } from "./startShared.ts";

const origin = "https://commons.example.com";

it.effect("a commons is set up with its address, and keeps it until another is given", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    /** Starts the way `t3 serve` does, and answers what the server then knows. */
    const start = Effect.fnUntraced(function* (
      publicOrigins: ReadonlyArray<string> | undefined,
      isAsked = true,
      isFlag = true,
    ) {
      const publicUrl = publicOrigins && { origins: publicOrigins, replacesRecorded: isFlag };
      const given = { ...config, publicUrl };
      if (isAsked) yield* startShared(given);
      return yield* Effect.map(MultiplayerStore.MultiplayerStore, (store) =>
        store.publicOrigins(),
      ).pipe(
        Effect.provide(
          MultiplayerStore.layer.pipe(
            Layer.provide(ProjectionStore.layer),
            Layer.provide(SqlitePersistence.layerCliConfig),
            Layer.provide(ServerConfig.layer(given)),
          ),
          { local: true },
        ),
      );
    });

    const refusal = yield* Effect.flip(startShared(config));
    expect(String((refusal as { cause?: unknown }).cause)).toContain("--public-url none");
    expect(yield* fs.exists(config.dbPath)).toBe(false);

    // One that ran as a personal environment has a database, and is refused all the same.
    yield* start(undefined, false);
    yield* Effect.flip(startShared(config));
    expect(isCommons(config.dbPath)).toBe(false);

    // Settings the server would stop on, which must not leave a commons behind.
    const wrongSettings = [
      { T3CODE_EMAIL_ATTESTER_URL: "https://auth.example.com" },
      { T3CODE_BETA_PASS_ISSUER: "https://auth.example.com" },
    ];
    for (const settings of wrongSettings)
      yield* start([origin]).pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(settings))),
        Effect.flip,
      );
    expect(isCommons(config.dbPath)).toBe(false);

    const variable = (address: string) => start([address], true, false);
    expect(yield* variable(origin)).toEqual([origin]);
    expect(yield* start(undefined)).toEqual([origin]);
    expect(yield* start(["https://new.example.com"], false)).toEqual(["https://new.example.com"]);
    // A service sets its variable on every start, which must not undo what the owner chose since.
    expect(yield* variable(origin)).toEqual(["https://new.example.com"]);
    expect(yield* start(undefined)).toEqual(["https://new.example.com"]);
    expect(yield* start([])).toEqual([]);
    expect(yield* variable(origin)).toEqual([]);
    expect(yield* start(undefined, false)).toEqual([]);

    // One from before the option starts, and does not know its address.
    yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql`ALTER TABLE shared_environment DROP COLUMN public_url`,
    ).pipe(Effect.provide(SqlitePersistence.layerCliConfig, { local: true }));
    expect(yield* start(undefined)).toBeUndefined();
    expect(yield* variable(origin)).toEqual([origin]);
  }).pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-start-shared-" })),
    Effect.scoped,
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);

it("an address is an origin and nothing more", () => {
  expect(parsePublicUrl([`${origin}/, http://10.0.0.2:3773`, origin])).toEqual({
    origins: [origin, "http://10.0.0.2:3773"],
    isAutomatic: false,
  });
  expect(parsePublicUrl(["none"])).toEqual({ origins: [], isAutomatic: false });
  expect(parsePublicUrl(["auto"])).toEqual({ origins: [], isAutomatic: true });
  expect(parsePublicUrl(["auto", origin])).toEqual({ origins: [origin], isAutomatic: true });
  for (const wrong of [
    "",
    "commons.example.com",
    "ftp://commons.example.com",
    `${origin}/join`,
    `${origin}:443`,
    "https://user@commons.example.com",
    "https://Commons.example.com",
    `${origin},`,
    `none,${origin}`,
    "none,auto",
  ])
    expect(parsePublicUrl([wrong]), wrong).toHaveProperty("problem");
});
