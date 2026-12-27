import { EnvironmentId, type TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { MultiplayerError } from "@t3tools/contracts/multiplayer";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

import * as ServerConfig from "../config.ts";
import { encryptedPeerOrigin } from "../peer/PeerLinks.ts";

const HANDOFF_TTL = Duration.hours(1);
const MAX_PAIRING_OUTPUT_BYTES = 64 * 1024;

interface Handoff {
  readonly origin: string;
  readonly environmentId: EnvironmentId;
  readonly file: string;
  code: Redacted.Redacted | undefined;
}

/** Finds the code in what `t3 pair` prints, in a pairing URL, or alone. Nothing else is passed on. */
export const pairingCodeIn = (output: string): string | undefined =>
  /[#&?]token=([0-9A-Za-z_-]{8,128})/.exec(output)?.[1] ??
  /^\s*([0-9A-Z-]{8,64})\s*$/.exec(output)?.[1];

/**
 * Takes the pairing code of a machine an agent prepared to its owner's app, past the transcript.
 * The agent only ever learns the path of an empty file this server made; the code in it goes once
 * to an app of the owner's, and only while the address answers as the machine that was named.
 */
export class HostHandoff extends Context.Service<
  HostHandoff,
  {
    /** The file for this card's pairing output. Asking again gives the same one. */
    readonly prepare: (
      card: TurnItemId,
      host: { readonly url: string; readonly environmentId: EnvironmentId },
    ) => Effect.Effect<string, MultiplayerError>;
    readonly open: (card: TurnItemId) => Effect.Effect<string, MultiplayerError>;
  }
>()("t3/multiplayer/HostHandoff") {}

const fail = (detail: string) => new MultiplayerError({ detail });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const http = yield* HttpClient.HttpClient;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const scope = yield* Effect.scope;
  const folder = path.join(stateDir, "host-handoff");
  const handoffs = new Map<TurnItemId, Handoff>();

  // Cards of an earlier server know nothing of these files any more.
  const clear = fileSystem.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore);
  yield* clear;
  yield* Effect.addFinalizer(() => clear);

  const prepare: HostHandoff["Service"]["prepare"] = Effect.fn("HostHandoff.prepare")(
    function* (card, host) {
      const known = handoffs.get(card);
      if (known !== undefined) return known.file;
      const origin = yield* Effect.flatMap(Effect.succeed(host.url), encryptedPeerOrigin).pipe(
        Effect.mapError((error) => fail(error.message)),
      );
      const name = Hex.encode(yield* random.randomBytes(16).pipe(Effect.orDie));
      const file = path.join(folder, name);
      yield* fileSystem.makeDirectory(folder, { recursive: true, mode: 0o700 }).pipe(
        // `wx` never follows or replaces an existing path.
        Effect.andThen(fileSystem.writeFile(file, new Uint8Array(), { flag: "wx", mode: 0o600 })),
        Effect.mapError(() => fail("Could not make a private file for the pairing code.")),
      );
      handoffs.set(card, {
        origin,
        environmentId: host.environmentId,
        file,
        code: undefined,
      });
      yield* Effect.sleep(HANDOFF_TTL).pipe(
        Effect.andThen(Effect.sync(() => handoffs.delete(card))),
        Effect.andThen(fileSystem.remove(file, { force: true })),
        Effect.ignore,
        Effect.forkIn(scope),
      );
      return file;
    },
  );

  const receive = Effect.fn("HostHandoff.receive")(function* (handoff: Handoff) {
    if (handoff.code !== undefined) return handoff.code;
    const output = yield* Effect.gen(function* () {
      const { size, type } = yield* fileSystem.stat(handoff.file);
      // A link put in its place would have this server read a file of the agent's choosing.
      const inPlace =
        (yield* fileSystem.realPath(handoff.file)) ===
        path.join(yield* fileSystem.realPath(folder), path.basename(handoff.file));
      return inPlace && type === "File" && size <= MAX_PAIRING_OUTPUT_BYTES
        ? yield* fileSystem.readFileString(handoff.file)
        : "";
    }).pipe(Effect.orElseSucceed(() => ""));
    const code = pairingCodeIn(output);
    if (code === undefined) {
      return yield* fail("Your agent has not brought the machine's pairing code yet.");
    }
    handoff.code = Redacted.make(code);
    yield* fileSystem.remove(handoff.file, { force: true }).pipe(Effect.ignore);
    return handoff.code;
  });

  const open: HostHandoff["Service"]["open"] = Effect.fn("HostHandoff.open")(function* (card) {
    const handoff = handoffs.get(card);
    if (handoff === undefined) {
      return yield* fail(
        "The pairing code for this machine is gone: it is kept for an hour and not across restarts.",
      );
    }
    const code = yield* receive(handoff);
    const answered = yield* http.get(`${handoff.origin}/.well-known/t3/environment`).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)),
      Effect.timeout("10 seconds"),
      Effect.mapError(() => fail(`T3 Code did not answer at ${handoff.origin}.`)),
    );
    if (answered.environmentId !== handoff.environmentId) {
      return yield* fail(
        `${handoff.origin} answers as another environment than the one that was prepared, so nothing was sent there.`,
      );
    }
    if (answered.capabilities.multiplayer !== true) {
      return yield* fail(
        `T3 Code at ${handoff.origin} is a version that people cannot share. Install the one this environment runs there.`,
      );
    }
    return Redacted.value(code);
  });

  return HostHandoff.of({ prepare, open });
});

export const layer = Layer.effect(HostHandoff, make);
