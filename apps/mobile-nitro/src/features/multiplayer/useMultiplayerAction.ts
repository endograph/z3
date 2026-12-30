import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadPerson } from "@t3tools/client-runtime/state/thread-access";
import { type EnvironmentId, GuestShareId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { MultiplayerAction, MultiplayerActionResult } from "@t3tools/contracts/multiplayer";
import { msg } from "gt-i18n";
import { useState } from "react";

import { m } from "../../i18n/messages.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert } from "../../ui/uikit.ts";
import { useStopGuestSharing } from "../thread/ThreadGuestShare.tsx";

/** Runs an action where threads are shared. Null when it failed, which `onRefused` or an alert says. */
export async function runMultiplayerAction(
  environmentId: EnvironmentId,
  input: MultiplayerAction,
  onRefused?: (reason: string) => void,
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
    const reason = errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again."));
    if (onRefused) onRefused(reason);
    else alert(m(msg("That did not work")), reason);
  }
  return null;
}

/** Ends what one person or link can open. */
export function useRemoveAccess(threadRef: ScopedThreadRef) {
  const { stopSharing, busy: stopping } = useStopGuestSharing();
  const [removing, setRemoving] = useState(false);
  const remove = async (person: Pick<ThreadPerson, "id" | "endedBy">) => {
    if (person.endedBy !== "thread.access.remove") {
      await stopSharing(threadRef, GuestShareId.make(person.id));
      return;
    }
    setRemoving(true);
    await runMultiplayerAction(threadRef.environmentId, {
      type: "thread.access.remove",
      id: person.id,
    });
    setRemoving(false);
  };
  return { remove, busy: removing || stopping };
}
