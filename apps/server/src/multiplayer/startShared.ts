import * as HostProcess from "@t3tools/shared/HostProcess";
import { decodeAllowFile, parseMemberGrant, parseMemberKeys } from "@t3tools/shared/memberIdentity";
import * as Console from "effect/Console";
import * as FileSystem from "effect/FileSystem";
import { provision } from "./grants.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as CliError from "effect/cli/CliError";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

const NOTICE =
  "This environment is a commons: everyone you add can use every file, login and program this computer account can. Each person signs in to their own coding agents. Run it on a machine or account set aside for that, not on someone's own.";

/** For `t3 serve --commons`, before the server starts: a refusal ends the command with its reason. */
export const startShared = Effect.fn("startShared")(function* (
  config: ServerConfig.ServerConfig["Service"],
  options: {
    owner?: string | undefined;
    allow?: ReadonlyArray<string>;
    allowFile?: string | undefined;
  } = {},
) {
  if ((yield* HostProcess.Platform) === "win32") {
    return yield* new CliError.UserError({ cause: "A commons needs Linux or macOS." });
  }
  const file =
    options.allowFile === undefined
      ? undefined
      : yield* (yield* FileSystem.FileSystem).readFileString(options.allowFile);
  const { owner, allowed } = yield* Effect.try({
    try: () => ({
      owner: options.owner === undefined ? [] : parseMemberKeys(options.owner),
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
    const reason = yield* MultiplayerStore.startShared(sql, config.baseDir);
    if (reason === null) yield* sql.withTransaction(provision(sql, owner, allowed));
    return reason;
  }).pipe(
    Effect.scoped,
    Effect.provide(
      SqlitePersistence.layerCliConfig.pipe(Layer.provide(ServerConfig.layer(config))),
    ),
  );
  if (refusal !== null) return yield* new CliError.UserError({ cause: refusal });
  yield* Console.log(NOTICE);
});
