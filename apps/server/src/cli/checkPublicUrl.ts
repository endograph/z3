import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";

import { parsePublicUrl } from "../multiplayer/publicUrl.ts";

/** For the installer, which must not register a service that cannot start. Prints what to store. */
export const checkPublicUrlCommand = Command.make("__public-url", {
  address: Argument.String("address"),
}).pipe(
  Command.unlisted,
  Command.withHandler(({ address }) => {
    const parsed = parsePublicUrl([address]);
    return "problem" in parsed
      ? Effect.fail(new CliError.UserError({ cause: parsed.problem }))
      : Console.log(
          [...(parsed.isAutomatic ? ["auto"] : []), ...parsed.origins].join(",") || "none",
        );
  }),
);
