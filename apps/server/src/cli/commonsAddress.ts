import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ensureAddress, readAddress } from "../multiplayer/commonsAddress.ts";
import { checkCanShare } from "../multiplayer/startShared.ts";
import { authLocationFlags, resolveCliAuthConfig } from "./config.ts";

export const commonsAddressCommand = Command.make("commons-address", {
  ...authLocationFlags,
  get: Flag.Boolean("get").pipe(
    Flag.withDescription(
      "Get an address if this commons has none. Someone has to approve it in a browser.",
    ),
    Flag.withDefault(false),
  ),
  renew: Flag.Boolean("renew").pipe(
    Flag.withDescription(
      "Get a new key to the address, and make the one this machine has useless. Someone has to approve it in a browser.",
    ),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Print the onz3.app address of this commons."),
  Command.withHandler(({ get, renew, ...flags }) =>
    Effect.gen(function* () {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
        prepareDirectories: false,
      });
      if (get || renew) {
        yield* checkCanShare(config);
        return yield* Console.log(yield* ensureAddress(config, { renew }));
      }
      const saved = yield* readAddress.pipe(
        Effect.provide(ServerSecretStore.layer.pipe(Layer.provide(ServerConfig.layer(config)))),
      );
      if (saved === undefined)
        return yield* new CliError.UserError({
          cause: "There is no onz3.app address here. Get one with t3 commons-address --get.",
        });
      yield* Console.log(saved.origin);
    }),
  ),
);
