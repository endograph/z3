import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import { descriptorOf, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as HostHandoff from "./HostHandoff.ts";

const stock = descriptorOf("environment-prepared", "Prepared");
const prepared = descriptorOf("environment-prepared", "Prepared", { multiplayer: true });
const card = TurnItemId.make("turn-item:sharing");

const layerHere = HostHandoff.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-host-handoff-" })),
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("only a pairing code leaves the agent's file, and only while the host is that host", () =>
  Effect.gen(function* () {
    const host = yield* servePeer(prepared, Layer.empty);
    const handoff = yield* HostHandoff.HostHandoff;
    const files = yield* FileSystem.FileSystem;
    const reasonOf = (id: TurnItemId) =>
      handoff.open(id).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );
    const target = { url: host.url, environmentId: prepared.environmentId };

    // Not a LAN address either, though a person may link to one themselves.
    for (const url of ["http://shared.example", "http://192.168.1.20:3773"]) {
      const plain = yield* Effect.flip(handoff.prepare(card, { ...target, url }));
      expect(plain.message).toContain("https");
    }
    expect(yield* reasonOf(card)).toContain("gone");

    const file = yield* handoff.prepare(card, target);
    expect((yield* files.stat(file)).mode & 0o777).toBe(0o600);
    expect(yield* reasonOf(card)).toContain("has not brought");

    // Other text never gets out, whether it is written there or linked to from there.
    yield* files.writeFileString(file, "-----BEGIN PRIVATE KEY-----\nabc");
    expect(yield* reasonOf(card)).toContain("has not brought");
    const secret = yield* files.makeTempFileScoped();
    yield* files.writeFileString(secret, "https://elsewhere.example/#token=NOTYOURS1234");
    yield* files.remove(file);
    yield* files.symlink(secret, file);
    expect(yield* reasonOf(card)).toContain("has not brought");
    yield* files.remove(file);

    yield* files.writeFileString(file, `Pair at ${host.url}/pair#token=ABCD2345WXYZ\nCode expires`);
    yield* Ref.set(host.descriptor, descriptorOf("environment-other", "Other"));
    expect(yield* reasonOf(card)).toContain("another environment");
    expect(yield* files.exists(file)).toBe(false);

    yield* Ref.set(host.descriptor, stock);
    expect(yield* reasonOf(card)).toContain("cannot share");
    yield* Ref.set(host.descriptor, prepared);
    expect(yield* handoff.open(card)).toBe("ABCD2345WXYZ");
    expect(yield* reasonOf(TurnItemId.make("turn-item:other"))).toContain("gone");
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerHere, NodeHttpServer.layerTest))),
);
