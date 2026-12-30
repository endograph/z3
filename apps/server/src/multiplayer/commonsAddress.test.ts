import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ADDRESS_CLAIM_TYP, isServiceAddress } from "@t3tools/shared/commonsAddress";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ensureAddress, readAddress } from "./commonsAddress.ts";

it.effect("a commons keeps its address over restarts, and renews only its key", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const claims: Array<{ typ: string; aud: string; machine?: string }> = [];
    let origin = "https://calm-otter-100.onz3.app";
    let isApproved = true;
    const polled = yield* Queue.unbounded<string>();
    const http = HttpClient.make((request) => {
      const body = (request.body as unknown as { body: Uint8Array | string }).body;
      const [head, payload] = (typeof body === "string" ? body : new TextDecoder().decode(body))
        .split(".", 2)
        .map((part) => JSON.parse(Buffer.from(part, "base64url").toString()));
      if (request.url.endsWith("/claims")) {
        claims.push({ typ: head.typ, ...payload });
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ claim: "c", code: "BCDF-GHJK", url: "https://onz3.app/claim/c" }),
          ),
        );
      }
      Queue.offerUnsafe(polled, payload.claim);
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json(
            isApproved
              ? { state: "approved", origin, token: `token-${claims.length}` }
              : { state: "waiting" },
          ),
        ),
      );
    });
    const ensure = (renew = false) =>
      ensureAddress(config, { renew }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.result,
      );
    const saved = readAddress.pipe(
      Effect.provide(ServerSecretStore.layer.pipe(Layer.provide(ServerConfig.layer(config)))),
    );

    // Stopped while it waits, it goes on with the same claim, which may be approved by then.
    const stopWhileWaiting = Effect.fnUntraced(function* (renew: boolean) {
      isApproved = false;
      yield* Queue.clear(polled);
      const waiting = yield* Effect.forkChild(ensure(renew));
      yield* Queue.take(polled);
      yield* Fiber.interrupt(waiting);
      isApproved = true;
    });
    yield* stopWhileWaiting(false);
    expect(yield* ensure()).toMatchObject({ success: origin });
    expect(claims).toMatchObject([{ typ: ADDRESS_CLAIM_TYP, aud: "https://onz3.app" }]);
    expect(yield* saved).toEqual({ origin, token: "token-1" });
    expect(yield* ensure()).toMatchObject({ success: origin });
    expect(claims.length).toBe(1);
    expect(yield* ensure(true)).toMatchObject({ success: origin });
    expect(yield* saved).toEqual({ origin, token: "token-2" });

    // A renewal never goes on with an earlier claim, which someone who left may know.
    yield* stopWhileWaiting(true);
    expect(claims.length).toBe(3);
    expect(yield* ensure(true)).toMatchObject({ success: origin });
    expect(claims.length).toBe(4);

    // An origin members would sign in at, so not any the answer names.
    origin = "https://commons.example.com";
    expect(yield* ensure(true)).toHaveProperty("failure");
    expect(yield* saved).toMatchObject({ token: "token-4" });
  }).pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-commons-address-" })),
    Effect.scoped,
    Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  ),
);

it("only names of the service's own form get its cookies", () => {
  expect(isServiceAddress("https://calm-otter-100.onz3.app")).toBe(true);
  for (const other of [
    "https://onz3.app",
    "http://calm-otter-100.onz3.app",
    "https://calm-otter-100.onz3.app.example.com",
    "https://a.calm-otter-100.onz3.app",
    "https://calm-otter-100.onz3.app:8443",
  ])
    expect(isServiceAddress(other), other).toBe(false);
});
