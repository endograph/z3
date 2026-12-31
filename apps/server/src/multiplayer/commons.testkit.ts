import * as NodeServices from "@effect/platform-node/NodeServices";
import { EMAIL_ATTESTATION_TYP, importAttester } from "@t3tools/shared/emailAttestation";
import { hostKeyThumbprint } from "@t3tools/shared/hostRequest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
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
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as CommonsSignIn from "./CommonsSignIn.ts";
import * as EmailChecks from "./EmailChecks.ts";
import * as Enrollment from "./Enrollment.ts";
import * as MemberLinks from "./MemberLinks.ts";
import * as Multiplayer from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import * as PersonalAccounts from "./PersonalAccounts.ts";
import { current as attester, issuer as attesterUrl, pemOf } from "./signInService.testkit.ts";

const attesterPem = pemOf(attester);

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
  layerHttp: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer,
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
    Layer.provideMerge(EmailChecks.layer),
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
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          T3CODE_EMAIL_ORIGINS: "https://work.example.com",
          T3CODE_EMAIL_ATTESTER_URL: attesterUrl,
          T3CODE_EMAIL_ATTESTER_PUBLIC_KEY: attesterPem,
          ...config,
        }),
      ),
    ),
    Layer.provideMerge(
      makeMcpTestBaseLayer({
        prefix: "t3-thread-invites-",
        settings: { guestSharingEnabled: true },
        ...(databaseLayer === undefined ? {} : { databaseLayer }),
      }),
    ),
  );
/** A commons nobody but its owner is in. */
export const layerCommonsDatabase = Layer.effectDiscard(
  Effect.flatMap(SqlClient.SqlClient, MultiplayerStore.recordShared).pipe(Effect.orDie),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer))));

const base64 = (value: string) => Buffer.from(value).toString("base64url");

/** What the sign-in service answers for someone who proved `address` to it. */
export const attest = Effect.fnUntraced(function* (
  challenge: { readonly environmentId: string; readonly nonce: string },
  address: string,
  jkt: string,
  signer = attester,
  typ: string = EMAIL_ATTESTATION_TYP,
  check?: string,
) {
  const { kid } = yield* importAttester(attesterUrl, pemOf(signer));
  const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1000);
  const body = [
    { alg: signer.jwk.alg, kid, typ },
    {
      iss: attesterUrl,
      sub: `subject of ${address}`,
      email: address,
      aud: `env:${challenge.environmentId}`,
      env_key: hostKeyThumbprint((yield* EnvironmentKeys.EnvironmentSigningKey).publicKey),
      nonce: challenge.nonce,
      cnf: { jkt },
      ...(check === undefined ? {} : { check }),
      iat,
      exp: iat + 60,
    },
  ]
    .map((part) => base64(JSON.stringify(part)))
    .join(".");
  return `${body}.${signer.sign(new TextEncoder().encode(body))}`;
});
