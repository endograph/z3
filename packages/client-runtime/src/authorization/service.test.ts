import { expect, it } from "@effect/vitest";
import { AuthAccessTokenType } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { RelayMobileClientId } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { type ConnectionCredential, DpopConnectionCredential } from "../connection/catalog.ts";
import { ConnectionCredentialStore } from "../connection/credentialStore.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import { layer as managedRelayLayer, ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import * as RpcHttp from "../rpc/http.ts";
import { layerWithOptions, RemoteEnvironmentAuthorization } from "./service.ts";
import { type RemoteDpopAccessToken, RemoteDpopAccessTokenStore } from "./tokenStore.ts";

const HOUR = 3_600;
const connection = { connectionId: "work", httpBaseUrl: "https://work.example.com" };

it.effect("renews a sign-in until its last token, uses that one up and then stops", () => {
  const saved = new Map<string, ConnectionCredential>();
  const relayTokens = new Map<EnvironmentId, RemoteDpopAccessToken>();
  // The sign-in ends after two and a half hours, whatever is renewed.
  let left = 2.5 * HOUR;
  let renewals = 0;
  const fetchFn = (async (input: RequestInfo | URL) => {
    expect(String(input)).toBe(`${connection.httpBaseUrl}/oauth/token`);
    renewals += 1;
    left -= HOUR - 60;
    return Response.json({
      access_token: `token-${renewals}`,
      issued_token_type: AuthAccessTokenType,
      token_type: "DPoP",
      expires_in: Math.min(HOUR, left),
      session_expires_in: left,
      scope: "orchestration:read",
    });
  }) as typeof fetch;
  return Effect.gen(function* () {
    const remote = yield* RemoteEnvironmentAuthorization;
    saved.set(
      "work",
      DpopConnectionCredential.from(
        {
          access_token: "token-0",
          issued_token_type: AuthAccessTokenType,
          token_type: "DPoP",
          expires_in: HOUR,
          session_expires_in: left,
          scope: "orchestration:read",
        },
        0,
      ),
    );
    const renewing = yield* remote
      .renewDpopBeforeExpiry({
        expectedEnvironmentId: EnvironmentId.make("work"),
        expiresAtEpochMs: HOUR * 1_000,
        directConnection: connection,
      })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("2 hours");
    // The second renewal lasts as long as the sign-in, so the loop is over.
    yield* Fiber.join(renewing);
    expect(renewals).toBe(2);
    const last = saved.get("work");
    expect(last).toMatchObject({ accessToken: "token-2", isLast: true });
    yield* TestClock.setTime((last as DpopConnectionCredential).expiresAtEpochMs - 1_000);
    expect(yield* remote.authorizeDirectDpopHttp(connection)).toMatchObject({
      accessToken: "token-2",
    });
    expect(renewals).toBe(2);
  }).pipe(
    Effect.provide(
      layerWithOptions().pipe(
        Layer.provide(
          Layer.mergeAll(
            managedRelayLayer({ relayUrl: "", clientId: RelayMobileClientId }),
            Layer.succeed(ClientCapabilities.CloudSession, {
              identity: Effect.succeedNone,
              clerkToken: Effect.succeed("signed-out"),
            }),
            Layer.succeed(ClientCapabilities.RelayDeviceIdentity, {
              deviceId: Effect.succeedNone,
            }),
            Layer.succeed(ClientCapabilities.ClientPresentation, {
              metadata: { label: "Test", deviceType: "desktop" },
            }),
            Layer.succeed(RemoteDpopAccessTokenStore, {
              get: (id) => Effect.sync(() => Option.fromUndefinedOr(relayTokens.get(id))),
              put: (token) => Effect.sync(() => void relayTokens.set(token.environmentId, token)),
              remove: (id) => Effect.sync(() => void relayTokens.delete(id)),
              markTunnelFailed: () => Effect.void,
            }),
            Layer.succeed(ConnectionCredentialStore, {
              get: (id) => Effect.sync(() => Option.fromUndefinedOr(saved.get(id))),
              put: (id, credential) => Effect.sync(() => void saved.set(id, credential)),
              remove: (id) => Effect.sync(() => void saved.delete(id)),
            }),
          ),
        ),
        Layer.provide(
          Layer.merge(
            RpcHttp.layerRemoteHttpClient(fetchFn),
            Layer.succeed(ManagedRelayDpopSigner, {
              thumbprint: Effect.succeed("transport"),
              createProof: () => Effect.succeed("proof"),
            }),
          ),
        ),
      ),
    ),
  );
});
