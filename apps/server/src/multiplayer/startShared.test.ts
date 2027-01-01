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
import { makeFakeAuthorizer, Z3_ISSUER } from "./fakeAuthorizer.testkit.ts";
import { isCommons, readSignInSetting } from "./isCommons.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { parsePublicUrl } from "./publicUrl.ts";
import { clientSecretName, readSignIn } from "./signInRecords.ts";
import { hasEmailSignIn } from "./signInService.ts";
import { startShared } from "./startShared.ts";
import { checkSignIn, readPersonalSignIn, type SignInOptions } from "./startSignIn.ts";

const origin = "https://commons.example.com";
const withSettings = (settings: Record<string, string> = {}) =>
  Effect.provide(
    ConfigProvider.layer(
      ConfigProvider.fromUnknown({ T3CODE_BETA_PASS_ISSUER: Z3_ISSUER, ...settings }),
    ),
  );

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
      // Its client would then be the commons's own address, which that service does not know.
      [{ ...options, signInClient: undefined }, "refuses the client https://commons.example.com"],
      [{ ...options, signInLasts: undefined }, "the only way into the commons"],
      [{ ...options, signInWithLinks: true }, "Use one of them"],
      [{ ...options, signIn: "z3" }, "Leave out the client ID"],
      [{ ...rest, signInClient: undefined, signInLasts: "token" }, "five minutes"],
      [{ ...options, signInLasts: Duration.zero }, "--sign-in-lasts"],
      [{ ...options, owner: undefined }, "--owner email:me@example.com"],
      [{ ...options, owner: "k".repeat(43) }, "--owner email:me@example.com"],
      [{ ...options, allow: [`Bob=key:es384:${"k".repeat(64)}`] }, "needs an email address"],
      [{ ...options, signIn: "http://id.example.com" }, "https://"],
      [{ ...options, signIn: "https://id.example.com/" }, "calls itself"],
      [{ ...options, signInSecretFile: "/nowhere" }, "unreadable"],
    ];
    for (const [given, says] of wrong) expect(yield* refusal(given)).toContain(says);
    for (const address of [
      null,
      { ...publicUrl, origins: [] },
      { ...publicUrl, origins: ["http://commons.example.com"] },
    ])
      expect(yield* refusal(options, address)).toContain("https:// address");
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
    expect(yield* refusal({ signInWithLinks: true })).toContain("t3 commons-sign-in");
    expect(yield* refusal({}, { ...publicUrl, origins: [] })).toContain("https:// address");
    yield* start({}, { ...publicUrl, origins: ["https://other.example.com", origin] });
    const people = Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ require_email: string }>`SELECT require_email FROM shared_grants ORDER BY 1`,
    ).pipe(Effect.provide(SqlitePersistence.layerCliConfig, { local: true }));
    expect((yield* people).map((row) => row.require_email)).toEqual([
      "alice@example.com",
      "me@example.com",
    ]);
  }).pipe(
    withSettings(),
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-start-sign-in-" })),
    Effect.scoped,
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);

it.effect("links and keys go on beside a service, which need not answer", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const started = { ...config, publicUrl: { origins: [origin], replacesRecorded: true } };
    const refused = (given: SignInOptions) =>
      Effect.map(Effect.flip(checkSignIn(started, given)), ({ cause }) => String(cause));
    // Nothing is asked for, so nothing is checked or remembered.
    expect(yield* checkSignIn(started, { signInSecret: Redacted.make("s") })).toEqual({});
    const signIn = "https://id.example.com";
    const other = yield* checkSignIn(started, { signIn, signInWithLinks: true });
    const settings = { issuer: signIn, clientId: undefined, lasts: undefined };
    expect(other).toEqual({ settings });
    const z3 = yield* checkSignIn(started, { signIn: "z3" });
    expect(z3).toEqual({ settings: { ...settings, issuer: Z3_ISSUER } });
    expect(
      yield* refused({ signInLasts: Duration.days(7), owner: "email:me@example.com" }),
    ).toContain("could not be reached");

    yield* startShared(started, { signIn: other });
    expect(readSignInSetting(config.dbPath)).toEqual(settings);
    expect(yield* hasEmailSignIn(config.dbPath)).toBe(true);
    expect(yield* refused({ signIn: "z3" })).toContain("t3 commons-sign-in");
    expect(yield* refused({ signInLasts: Duration.days(7) })).toContain("t3 commons-sign-in");
    expect(yield* checkSignIn(started, { signIn, signInWithLinks: true })).toEqual({});
  }).pipe(
    Effect.provideService(FetchHttpClient.Fetch, async () => new Response(null, { status: 503 })),
    withSettings(),
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-start-links-" })),
    Effect.scoped,
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);

it.effect("nobody is closed in at Z3's service where the settings of before named another", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const started = { ...config, publicUrl: { origins: [origin], replacesRecorded: true } };
    const asked = { signInLasts: Duration.days(7), owner: "email:me@example.com" };
    const { cause } = yield* Effect.flip(checkSignIn(started, asked));
    expect(cause).toContain("--sign-in z3");
    expect(yield* checkSignIn(started, {})).toEqual({});
    yield* startShared(started);
    expect(yield* hasEmailSignIn(config.dbPath)).toBe(false);
  }).pipe(
    withSettings({ T3CODE_EMAIL_ATTESTER_URL: "https://mail.example.com" }),
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-start-before-" })),
    Effect.scoped,
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);

it.effect("an environment that is no commons takes a service, and nothing about its ways in", () =>
  Effect.gen(function* () {
    const signIn = "https://id.example.com";
    const refused = (given: SignInOptions) =>
      Effect.map(Effect.flip(readPersonalSignIn(given)), ({ cause }) => String(cause));
    expect(yield* readPersonalSignIn({ signInSecret: Redacted.make("s") })).toBeUndefined();
    expect(yield* readPersonalSignIn({ signIn, signInClient: "me" })).toEqual({
      issuer: signIn,
      clientId: "me",
      secret: undefined,
    });
    expect(yield* refused({ signIn, signInLasts: "token" })).toContain("require --commons");
    expect(yield* refused({ signInWithLinks: true })).toContain("require --commons");
    expect(yield* refused({ signInClient: "me" })).toContain("--sign-in https://");
    expect(yield* refused({ signIn: "z3", signInClient: "me" })).toContain("client ID");
  }).pipe(withSettings(), Effect.provide(NodeServices.layer)),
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
