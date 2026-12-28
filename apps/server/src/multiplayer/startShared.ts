import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as CliError from "effect/cli/CliError";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

/** For `t3 serve --shared`, before the server starts: a refusal ends the command with its reason. */
export const startShared = Effect.fn("startShared")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  const refusal = yield* Effect.gen(function* () {
    // A server that runs here would go on as the personal one it is.
    yield* ServerOwnership.holdServerOwnershipLock(config.serverRuntimeStatePath);
    return yield* MultiplayerStore.startShared(yield* SqlClient.SqlClient, config.baseDir);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      SqlitePersistence.layerCliConfig.pipe(Layer.provide(ServerConfig.layer(config))),
    ),
  );
  if (refusal !== null) return yield* new CliError.UserError({ cause: refusal });
});
