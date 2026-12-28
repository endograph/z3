import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerAction, MultiplayerActionResult } from "@t3tools/contracts/multiplayer";
import { useGT, useMessages } from "gt-react";

import { multiplayerEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** Runs a sharing action and tells the person when the server refuses it, or `onRefused` instead. */
export function useMultiplayerAction(
  environmentId: EnvironmentId,
  onRefused?: (reason: string) => void,
) {
  const gt = useGT();
  const m = useMessages();
  const run = useAtomCommand(multiplayerEnvironment.run, { reportFailure: false });
  return async (input: MultiplayerAction): Promise<MultiplayerActionResult | null> => {
    const result = await run({ environmentId, input });
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const title = gt`That did not work`;
      const reason =
        error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : undefined;
      if (onRefused) onRefused(reason ?? title);
      else {
        toastManager.add(stackedThreadToast({ type: "error", title, description: reason }));
      }
    }
    return null;
  };
}
