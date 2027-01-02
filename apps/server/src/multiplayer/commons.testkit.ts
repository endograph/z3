import * as NodeServices from "@effect/platform-node/NodeServices";
import { SIGN_IN_CALLBACK } from "@t3tools/shared/signInCallback";
import type { MemberSignInFinishRequest } from "@t3tools/contracts/multiplayer";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as SqlClient from "effect/sql/SqlClient";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as NativeAppIconResolver from "../assets/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as CommonsSignIn from "./CommonsSignIn.ts";
import * as Enrollment from "./Enrollment.ts";
import * as MemberLinks from "./MemberLinks.ts";
import * as Multiplayer from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import * as PersonalAccounts from "./PersonalAccounts.ts";
import { makeFakeAuthorizer, Z3_ISSUER } from "./fakeAuthorizer.testkit.ts";

/** Z3's service, which every environment here signs people in at unless it says otherwise. */
const z3Service = makeFakeAuthorizer({
  issuer: Z3_ISSUER,
  // oxlint-disable-next-line effecttsgo/global-date -- The tests that share it run on the real clock.
  now: () => Date.now(),
});

/** Answers requests without a socket, as `fetch` does. */
export const httpLayerOf = (answer: (request: Request) => Promise<Response>) => {
  // The library checks where an answer came from, which a made-up one does not know.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    let request = new Request(input, init);
    const { redirect, signal } = request;
    const first = await answer(request);
    const location = first.headers.get("location");
    if (location === null || redirect === "manual") {
      return Object.defineProperty(first, "url", { value: request.url });
    }
    request = new Request(location, { signal });
    return Object.defineProperty(await answer(request), "url", { value: request.url });
  };
  // Others share the usual one, which would keep the real `fetch`.
  return Layer.fresh(FetchHttpClient.layer).pipe(
    Layer.provideMerge(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );
};

const layerConnect = Layer.succeed(
  CloudManagedEndpointRuntime,
  CloudManagedEndpointRuntime.of({
    applyConfig: () => Effect.succeed({ status: "disabled" }),
    inspectConnector: Effect.succeed({
      pid: 1,
      readyConnections: 1,
      hostname: "box.example.com",
      origin: null,
      protocol: "http2",
      connectedOrConfiguredAt: Effect.succeed(0),
      tunnelChanged: Effect.succeed(false),
    }),
    readinessChanged: Stream.empty,
    recoveryRequests: Stream.empty,
    requestRecovery: () => Effect.void,
    restartConnector: () => Effect.succeed(false),
    tunnelConnected: Stream.empty,
    tunnelWanted: Stream.empty,
    withLinkStateLock: (effect) => effect,
  }),
);

export type DatabaseLayer = NonNullable<
  Parameters<typeof makeMcpTestBaseLayer>[0]
>["databaseLayer"];
export const layerWith = (
  databaseLayer?: DatabaseLayer,
  config: Record<string, string> = {},
  layerHttp: Layer.Layer<HttpClient.HttpClient> = httpLayerOf(z3Service.fetch),
  /** What its owner started it with as `--public-url`. */
  origins: ReadonlyArray<string> = ["https://work.example.com"],
) =>
  Layer.mergeAll(
    Multiplayer.layer,
    Enrollment.layer,
    MemberLinks.layerOAuth.pipe(Layer.provide(McpOAuth.layer)),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        GuestShareService.layer,
        PersonalAccounts.layer,
        ThreadViewers.layer,
        NativeAppIconResolver.layer,
        WorkspacePreviewRevisions.layer,
      ),
    ),
    Layer.provideMerge(CommandOutputHub.layer),
    Layer.provideMerge(AssetSigner.layer),
    // In the order of `server.ts`.
    Layer.provideMerge(CommonsSignIn.layer),
    Layer.provideMerge(MemberLinks.layerAuth),
    Layer.provideMerge(EnvironmentKeys.layer),
    Layer.provideMerge(EnvironmentAuth.layer),
    Layer.provideMerge(Layer.merge(MultiplayerStore.layer, OrchestrationEventStore.layer)),
    Layer.provide(layerConnect),
    Layer.provide(DocumentText.layer),
    Layer.provide(layerHttp),
    Layer.provide(
      Layer.succeed(
        AnalyticsService.AnalyticsService,
        makeTestAnalytics(() => Effect.succeed(true)),
      ),
    ),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provideMerge(
      Layer.effect(
        ServerConfig.ServerConfig,
        Effect.map(ServerConfig.ServerConfig, (base) => ({
          ...base,
          publicUrl: { origins, replacesRecorded: false },
        })),
      ),
    ),
    Layer.provideMerge(
      makeMcpTestBaseLayer({
        prefix: "t3-thread-invites-",
        settings: { guestSharingEnabled: true },
        ...(databaseLayer === undefined ? {} : { databaseLayer }),
      }),
    ),
    // Last, for the store too, which that base layer builds.
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({ T3CODE_BETA_PASS_ISSUER: Z3_ISSUER, ...config }),
      ),
    ),
  );
/** A commons nobody but its owner is in. */
export const layerCommonsDatabase = Layer.effectDiscard(
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    MultiplayerStore.recordShared(sql, ["https://work.example.com"]),
  ).pipe(Effect.orDie),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer))));

/** Signs in at Z3's service as whoever has this email, up to the pairing code. */
export const signInAs = Effect.fnUntraced(function* (
  address: string,
  proof: Parameters<NonNullable<typeof CommonsSignIn.CommonsSignIn.Service.flow>["finish"]>[1],
  parts: Partial<MemberSignInFinishRequest> = {},
) {
  const { flow } = yield* CommonsSignIn.CommonsSignIn;
  if (flow === undefined) throw new Error("Nobody can sign in with an email here");
  const { state, url } = yield* flow.start({
    callback: SIGN_IN_CALLBACK,
    thumbprint: proof.thumbprint,
  });
  z3Service.account = { email: address, email_verified: true };
  const response = yield* Effect.promise(() => z3Service.fetch(new Request(url)));
  const { searchParams } = new URL(response.headers.get("location") ?? "");
  const returned = new URL((yield* flow.returnTo(searchParams)) ?? "");
  const code = new URLSearchParams(returned.hash.slice(1)).get("code") ?? "";
  return yield* flow.finish({ code, state, ...parts }, proof);
});
