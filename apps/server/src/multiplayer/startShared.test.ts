import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { makeFakeAuthorizer } from "./fakeAuthorizer.testkit.ts";
import { isCommons } from "./isCommons.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { parsePublicUrl } from "./publicUrl.ts";
import { clientSecretName, readSignIn } from "./signInRecords.ts";
import { startShared } from "./startShared.ts";
import { checkSignIn, type SignInOptions } from "./startSignIn.ts";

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

it.effect("a commons with its own sign-in is checked first, and remembers all of it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const service = makeFakeAuthorizer({
      issuer: "https://id.example.com",
      clientId: "commons",
      now: () => 0,
    });
    const publicUrl = { origins: [origin], replacesRecorded: true };
    const settings = { issuer: service.issuer, clientId: "commons", lasts: Duration.days(7) };
    const options = {
      signIn: service.issuer,
      signInClient: "commons",
      signInLasts: Duration.days(7),
      owner: "email:Me@Example.com",
      allow: ["Alice=email:alice@example.com"],
    };
    /** Starts the way `t3 serve --commons` does, and answers what the commons then remembers. */
    const start = Effect.fnUntraced(
      function* (given: SignInOptions, address?: typeof publicUrl | null) {
        const started = {
          ...config,
          publicUrl: address === null ? undefined : (address ?? publicUrl),
        };
        const signIn = yield* checkSignIn(started, given);
        yield* startShared(started, { ...given, signIn });
        return yield* Effect.gen(function* () {
          const secret = yield* (yield* ServerSecretStore.ServerSecretStore).get(
            clientSecretName(settings),
          );
          return {
            signIn: yield* readSignIn(yield* SqlClient.SqlClient),
            secret: Option.getOrUndefined(
              Option.map(secret, (bytes) => new TextDecoder().decode(bytes)),
            ),
          };
        }).pipe(
          Effect.provide(
            Layer.merge(SqlitePersistence.layerCliConfig, ServerSecretStore.layer).pipe(
              Layer.provide(ServerConfig.layer(started)),
            ),
            { local: true },
          ),
        );
      },
      Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
        const request = new Request(input, init);
        // The library checks where an answer came from, which a made-up one does not know.
        return Object.defineProperty(await service.fetch(request), "url", { value: request.url });
      }),
    );
    const refusal = (...input: Parameters<typeof start>) =>
      start(...input).pipe(
        Effect.flip,
        Effect.map((error) => String("cause" in error ? error.cause : error)),
      );

    const { signIn: _, ...rest } = options;
    const wrong: ReadonlyArray<readonly [SignInOptions, string]> = [
      [rest, "--sign-in https://id.example.com"],
      [{ ...options, signInClient: undefined }, "--sign-in-client"],
      [{ ...options, signInLasts: undefined }, "--sign-in-lasts"],
      [{ ...options, signInLasts: Duration.zero }, "--sign-in-lasts"],
      [{ ...options, owner: undefined }, "--owner email:me@example.com"],
      [{ ...options, owner: "k".repeat(43) }, "--owner email:me@example.com"],
      [
        { ...options, allow: [`Bob=email:bob@example.com;key:es384:${"k".repeat(64)}`] },
        "email address only",
      ],
      [{ ...options, signIn: "http://id.example.com" }, "https://"],
      [{ ...options, signIn: "https://id.example.com/" }, "calls itself"],
      [{ ...options, signInSecretFile: "/nowhere" }, "unreadable"],
    ];
    for (const [given, says] of wrong) expect(yield* refusal(given)).toContain(says);
    const origins = [origin, "https://other.example.com"];
    for (const address of [
      null,
      { ...publicUrl, origins },
      { ...publicUrl, origins: [] },
      { ...publicUrl, origins: ["http://commons.example.com"] },
    ])
      expect(yield* refusal(options, address)).toContain("exactly one address");
    for (const [discovery, says] of [
      [{ issuer: "https://other.example.com" }, "calls itself"],
      [{ token_endpoint: "http://id.example.com/token" }, "token_endpoint"],
      [{ jwks_uri: undefined }, "does not describe"],
      [{ code_challenge_methods_supported: ["plain"] }, "PKCE"],
      [{ padding: "x".repeat(300_000) }, "too much"],
    ] as const) {
      service.discovery = discovery;
      expect(yield* refusal(options)).toContain(says);
    }
    service.discovery = { token_endpoint_auth_methods_supported: ["private_key_jwt"] };
    expect(yield* refusal({ ...options, signInSecret: Redacted.make("s") })).toContain(
      "client_secret_basic",
    );
    service.discovery = {};
    service.isDown = true;
    expect(yield* refusal(options)).toContain("503");
    expect(yield* fs.exists(config.dbPath)).toBe(false);

    service.isDown = false;
    expect(yield* start(options)).toEqual({ signIn: settings, secret: undefined });

    // Later starts need none of it and ask nobody, and may only change these two.
    service.isDown = true;
    const secret = (value: string) => ({ signInSecret: Redacted.make(value) });
    expect(yield* start({}, null)).toEqual({ signIn: settings, secret: undefined });
    expect(
      yield* start({ ...options, signInLasts: "token", owner: "k".repeat(43), ...secret("s\n") }),
    ).toEqual({ signIn: { ...settings, lasts: "token" }, secret: "s" });
    // One left over from another service changes nothing, so either counts only with this one.
    const { signIn: issuer, signInClient } = options;
    for (const given of [{}, { signIn: issuer }, { signInClient }]) {
      expect(yield* start({ ...given, ...secret("old") }, null)).toMatchObject({ secret: "s" });
      expect(yield* start({ ...given, signInLasts: Duration.days(1) }, null)).toMatchObject({
        signIn: { lasts: "token" },
      });
      yield* start({ ...given, signInSecretFile: "/nowhere" }, null);
    }
    expect(yield* start({ signIn: issuer, signInClient, ...secret("new") }, null)).toEqual({
      signIn: { ...settings, lasts: "token" },
      secret: "new",
    });
    for (const change of [{ signIn: "https://other.example.com" }, { signInClient: "other" }])
      expect(yield* refusal(change)).toContain("t3 commons-sign-in");
    expect(yield* refusal({}, { ...publicUrl, origins })).toContain("exactly one address");
    const people = Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ require_email: string }>`SELECT require_email FROM shared_grants ORDER BY 1`,
    ).pipe(Effect.provide(SqlitePersistence.layerCliConfig, { local: true }));
    expect((yield* people).map((row) => row.require_email)).toEqual([
      "alice@example.com",
      "me@example.com",
    ]);
  }).pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-start-sign-in-" })),
    Effect.scoped,
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);

it.effect("a commons that Z3 signs people in to cannot get a sign-in of its own", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const publicUrl = { origins: [origin], replacesRecorded: true };
    const started = { ...config, publicUrl };
    expect(yield* checkSignIn(started, { signInSecret: Redacted.make("s") })).toBeUndefined();
    yield* startShared(started);
    const asked = { signIn: "https://id.example.com", signInClient: "commons" };
    const { cause } = yield* Effect.flip(checkSignIn(started, asked));
    expect(cause).toContain("t3 commons-sign-in");
    expect(yield* checkSignIn(started, {})).toBeUndefined();
  }).pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-start-plain-" })),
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
