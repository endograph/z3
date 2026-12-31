import * as HostProcess from "@t3tools/shared/HostProcess";
import { decodeAllowFile, parseMemberGrant, parseMemberKeys } from "@t3tools/shared/memberIdentity";
import * as Console from "effect/Console";
import * as FileSystem from "effect/FileSystem";
import { provision } from "./grants.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as CliError from "effect/cli/CliError";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { readUse } from "./isCommons.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { alreadyUsed, NEEDS_PUBLIC_URL } from "./publicUrl.ts";
import { changeLasts, CLIENT_SECRET_NAME } from "./signInRecords.ts";
import { checkSignInSettings } from "./signInService.ts";
import type { SignInChange } from "./startSignIn.ts";

const NOTICE =
  "This environment is a commons: everyone you add can use every file, login and program this computer account can. Each person signs in to their own coding agents. Run it on a machine or account set aside for that, not on someone's own.";

/** Refuses where this environment is not a commons and cannot become one, without changing it. */
export const checkCanShare = Effect.fn("checkCanShare")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  if ((yield* HostProcess.Platform) === "win32") {
    return yield* new CliError.UserError({ cause: "A commons needs Linux or macOS." });
  }
  // The store decides again, under the lock.
  const use = yield* Effect.sync(() => readUse(config.dbPath));
  if (use === "used") return yield* new CliError.UserError({ cause: alreadyUsed(config.baseDir) });
  // The server stops on these too, but by then this would be a commons for good.
  yield* checkSignInSettings.pipe(
    Effect.mapError((problem) => new CliError.UserError({ cause: problem })),
  );
  return use;
});

const saveClientSecret = Effect.fn("startShared.saveClientSecret")(function* (secret: string) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  yield* secrets.set(CLIENT_SECRET_NAME, new TextEncoder().encode(secret));
});

/** For a start without `--commons`, which takes this one setting from the environment. */
export const replaceClientSecret = Effect.fn("replaceClientSecret")(function* (
  config: ServerConfig.ServerConfig["Service"],
  secret: string,
) {
  yield* ServerOwnership.holdServerOwnershipLock(config.serverRuntimeStatePath);
  yield* saveClientSecret(secret).pipe(
    Effect.provide(ServerSecretStore.layer.pipe(Layer.provide(ServerConfig.layer(config)))),
  );
}, Effect.scoped);

/** For `t3 serve --commons`, before the server starts: a refusal ends the command with its reason. */
export const startShared = Effect.fn("startShared")(function* (
  config: ServerConfig.ServerConfig["Service"],
  options: {
    owner?: string | undefined;
    allow?: ReadonlyArray<string>;
    allowFile?: string | undefined;
    signIn?: SignInChange | undefined;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const use = yield* checkCanShare(config);
  if (use === "unused" && config.publicUrl === undefined) {
    return yield* new CliError.UserError({ cause: NEEDS_PUBLIC_URL });
  }
  const file =
    options.allowFile === undefined ? undefined : yield* fs.readFileString(options.allowFile);
  const { owner, allowed } = yield* Effect.try({
    try: () => ({
      owner:
        options.owner === undefined || options.signIn?.ownerEmail !== undefined
          ? []
          : parseMemberKeys(options.owner),
      allowed: [...(options.allow ?? []), ...(file === undefined ? [] : decodeAllowFile(file))].map(
        parseMemberGrant,
      ),
    }),
    catch: () =>
      new CliError.UserError({
        cause:
          "Invalid owner key set or member grant. Use Name=email:address;key:algorithm:fingerprint.",
      }),
  });
  const refusal = yield* Effect.gen(function* () {
    // A server that runs here would go on as the personal one it is.
    yield* ServerOwnership.holdServerOwnershipLock(config.serverRuntimeStatePath);
    const sql = yield* SqlClient.SqlClient;
    const { signIn } = options;
    // Together, so that a start that fails halfway leaves no commons without its people.
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const reason = yield* MultiplayerStore.startShared(
          sql,
          config.baseDir,
          config.publicUrl?.origins,
          signIn?.settings,
        );
        if (reason !== null) return reason;
        yield* provision(sql, owner, allowed, signIn?.ownerEmail);
        if (signIn?.lasts !== undefined) yield* changeLasts(sql, signIn.lasts);
        if (signIn?.secret !== undefined) {
          yield* saveClientSecret(signIn.secret);
        } else if (signIn?.settings !== undefined) {
          // One that an earlier setup left here belongs to another service.
          yield* (yield* ServerSecretStore.ServerSecretStore).remove(CLIENT_SECRET_NAME);
        }
        return null;
      }),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(SqlitePersistence.layerCliConfig, ServerSecretStore.layer).pipe(
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
  );
  if (refusal !== null) return yield* new CliError.UserError({ cause: refusal });
  yield* Console.log(NOTICE);
});
