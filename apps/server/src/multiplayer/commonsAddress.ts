/** Gets this commons an address below onz3.app and keeps its key. See infra/relay/commons-addresses.md. */
import {
  ADDRESS_CLAIM_SECONDS,
  ADDRESS_CLAIM_TYP,
  ADDRESS_POLL_TYP,
  AddressAnswer,
  AddressClaim,
  COMMONS_ADDRESS_SERVICE,
  isServiceAddress,
  MACHINE_NAME,
} from "@t3tools/shared/commonsAddress";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpServer from "effect/http/HttpServer";
import * as CliError from "effect/cli/CliError";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as ServerActivation from "../serverActivation.ts";
import { loopbackUrlHostForAddress } from "../startupAccess.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

const SECRET = "commons-address";
/** The first claim, which someone may approve while this process is not running. */
const CLAIM_SECRET = "commons-address-claim";
const SavedAddress = Schema.fromJsonString(
  Schema.Struct({ origin: Schema.String, token: Schema.String }),
);
const decodeSaved = Schema.decodeEffect(SavedAddress);
const encodeSaved = Schema.encodeEffect(SavedAddress);
const SavedClaim = Schema.fromJsonString(AddressClaim);
const decodeSavedClaim = Schema.decodeEffect(SavedClaim);
const encodeSavedClaim = Schema.encodeEffect(SavedClaim);
const decodeClaim = Schema.decodeUnknownEffect(AddressClaim);
const decodeAnswer = Schema.decodeUnknownEffect(AddressAnswer);

export const readAddress = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const saved = yield* secrets.get(SECRET);
  return Option.isNone(saved)
    ? undefined
    : yield* decodeSaved(new TextDecoder().decode(saved.value));
});

const machineName = Effect.map(HostProcess.Hostname, (hostname) => {
  const name = hostname
    .replace(/\.local$/u, "")
    .replaceAll(/[^\p{L}\p{N} ._()-]/gu, "-")
    .slice(0, 64);
  return MACHINE_NAME.test(name) ? name : "commons";
});

const pemToBase64UrlSpki = (pem: string): string | undefined => {
  const body = pem
    .replace(/\\n/gu, "\n")
    .replace(/-----(BEGIN|END) PUBLIC KEY-----/gu, "")
    .replace(/\s+/gu, "");
  if (body.length === 0) return undefined;
  const der = Base64.decode(body);
  return Result.isSuccess(der) ? Base64Url.encode(der.success) : undefined;
};

/** Asks for an address, or for a new key to the one this environment has, and waits for approval. */
const claim = Effect.fn("commonsAddress.claim")(function* (isRenewal: boolean) {
  const service = yield* Config.String("T3CODE_COMMONS_ADDRESS_URL").pipe(
    Config.withDefault(COMMONS_ADDRESS_SERVICE),
  );
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const signing = yield* EnvironmentKeys.EnvironmentSigningKey;
  const http = yield* HttpClient.HttpClient;
  const post = Effect.fnUntraced(function* (path: string, typ: string, payload: object) {
    const iat = Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1000);
    const envKey = pemToBase64UrlSpki(signing.publicKey);
    const token = yield* signing.sign({
      typ,
      payload: { aud: service, envKey, ...payload, iat, exp: iat + 120 },
    });
    const response = yield* http.post(`${service}${path}`, { body: HttpBody.text(token) });
    return yield* response.json;
  }, Effect.timeout("20 seconds"));

  const poll = (id: string) =>
    post("/claims/poll", ADDRESS_POLL_TYP, { claim: id }).pipe(
      Effect.flatMap(decodeAnswer),
      // The network of a new machine may come and go.
      Effect.orElseSucceed((): AddressAnswer => ({ state: "waiting" })),
    );

  // By its id. Everyone here can copy the environment's key, so that alone must not collect a token.
  // A renewal takes only a claim of its own: someone who left may know a saved one.
  const unfinished = isRenewal ? Option.none() : yield* secrets.get(CLAIM_SECRET);
  let open = Option.isNone(unfinished)
    ? undefined
    : yield* decodeSavedClaim(new TextDecoder().decode(unfinished.value));
  if (open !== undefined && (yield* poll(open.claim)).state === "refused") open = undefined;
  if (open === undefined) {
    const answer = yield* post("/claims", ADDRESS_CLAIM_TYP, { machine: yield* machineName }).pipe(
      Effect.mapError(
        () =>
          new CliError.UserError({
            cause: `${service} did not answer. Try again later, or use an address of your own with --public-url.`,
          }),
      ),
    );
    open = yield* decodeClaim(answer).pipe(
      Effect.catch(() =>
        decodeAnswer(answer).pipe(
          Effect.map((refused) => ("reason" in refused ? refused.reason : "")),
          Effect.orElseSucceed(() => ""),
          Effect.flatMap((reason) =>
            Effect.fail(
              new CliError.UserError({ cause: `${service} refused the request. ${reason}`.trim() }),
            ),
          ),
        ),
      ),
    );
    if (!isRenewal)
      yield* secrets.set(CLAIM_SECRET, new TextEncoder().encode(yield* encodeSavedClaim(open)));
  }
  const { claim: id, code, url } = open;
  // On stderr: the installer stores what comes out on stdout.
  yield* Console.error(
    `To give this commons its address, open this page on any device and sign in:\n\n  ${url}\n\nCheck that it shows the code ${code}. Waiting for up to ${ADDRESS_CLAIM_SECONDS / 60} minutes.`,
  );
  const result = yield* poll(id).pipe(
    Effect.repeat({
      while: ({ state }) => state === "waiting",
      schedule: Schedule.spaced("3 seconds"),
    }),
    Effect.timeoutOption(`${ADDRESS_CLAIM_SECONDS + 60} seconds`),
  );
  if (Option.isNone(result) || result.value.state === "waiting")
    return yield* new CliError.UserError({ cause: "Nobody approved the request in time." });
  if (result.value.state === "refused")
    return yield* new CliError.UserError({ cause: result.value.reason });
  const { origin, token } = result.value;
  if (!isServiceAddress(origin, service))
    return yield* new CliError.UserError({
      cause: `${service} gave an address that is not its own.`,
    });
  yield* secrets.set(SECRET, new TextEncoder().encode(yield* encodeSaved({ origin, token })));
  yield* secrets.remove(CLAIM_SECRET);
  return origin;
});

/** The address this environment has. Gets one if it has none, or a new key to it with `renew`. */
export const ensureAddress = Effect.fn("commonsAddress.ensure")(function* (
  config: ServerConfig.ServerConfig["Service"],
  options: { readonly renew?: boolean } = {},
) {
  return yield* Effect.gen(function* () {
    const saved = yield* readAddress;
    return saved === undefined || options.renew === true
      ? yield* claim(options.renew === true)
      : saved.origin;
  }).pipe(
    Effect.provide(
      EnvironmentKeys.layer.pipe(
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
  );
});

/** Connects a commons to its address, beside T3 Connect and without it. */
export const layerConnector = Layer.effectDiscard(
  ServerActivation.forkParked(
    Effect.gen(function* () {
      const store = yield* MultiplayerStore.MultiplayerStore;
      const saved = yield* readAddress;
      // The owner may have moved to an address of their own since.
      if (saved === undefined || !store.publicOrigins()?.includes(saved.origin)) return;
      const { address } = yield* HttpServer.HttpServer;
      if (typeof address === "string" || !("port" in address)) return;
      const runtime = yield* ManagedEndpointRuntime.make.pipe(
        Effect.provideService(
          ManagedEndpointRuntime.LocalOrigin,
          `http://${loopbackUrlHostForAddress(address)}:${address.port}`,
        ),
      );
      let token = saved.token;
      /** Applies the token saved last, which `t3 commons-address --renew` replaces meanwhile. */
      const connect = Effect.gen(function* () {
        token = (yield* readAddress)?.token ?? token;
        return yield* runtime.applyConfig({
          providerKind: "cloudflare_tunnel",
          connectorToken: token,
        });
      });
      // Nothing else tries again when the relay client is missing or does not start.
      const connectWithRetry = connect.pipe(
        Effect.tap((status) =>
          status.status === "failed"
            ? Effect.logInfo("The address of this commons is not connected yet", { status })
            : Effect.void,
        ),
        Effect.repeat({
          while: ManagedEndpointRuntime.isRetryableManagedEndpointRuntimeStatus,
          schedule: Schedule.exponential("1 second").pipe(
            Schedule.modifyDelay(({ duration }) =>
              Effect.succeed(Duration.min(duration, Duration.seconds(30))),
            ),
          ),
        }),
        Effect.catch((cause) =>
          Effect.logWarning("Could not connect the address of this commons", { cause }),
        ),
      );
      yield* connectWithRetry;
      yield* runtime.recoveryRequests.pipe(
        Stream.runForEach(({ tunnelRejected }) =>
          Effect.gen(function* () {
            const rejected = token;
            if ((yield* readAddress)?.token === rejected) {
              // A renewal ends the old token some seconds before this machine has the new one.
              yield* Effect.sleep("10 seconds");
              if (tunnelRejected && (yield* readAddress)?.token === rejected)
                yield* Effect.logWarning(
                  `${saved.origin} no longer accepts this commons. Run t3 commons-address --renew here. If that is refused, the address was turned off.`,
                );
            }
            yield* connectWithRetry;
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not reconnect the address of this commons", { cause }),
            ),
          ),
        ),
      );
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not connect the address of this commons", { cause }),
      ),
    ),
  ),
);
