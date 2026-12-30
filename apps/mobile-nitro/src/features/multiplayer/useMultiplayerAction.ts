import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, GuestShareId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerAction, MultiplayerActionResult } from "@t3tools/contracts/multiplayer";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert } from "../../ui/uikit.ts";

/** Runs an action where threads are shared, and says so when it fails. Null when it did. */
export async function runMultiplayerAction(
  environmentId: EnvironmentId,
  input: MultiplayerAction,
): Promise<MultiplayerActionResult | null> {
  // The answers are credentials; keep them out of the console.
  const result = await runAtomCommand(
    appAtomRegistry,
    multiplayerEnvironment.run,
    { environmentId, input },
    { reportFailure: false, reportDefect: false },
  );
  if (result._tag === "Success") return result.value;
  if (!isAtomCommandInterrupted(result)) {
    alert(
      m(msg("That did not work")),
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
    );
  }
  return null;
}

