import type { ThreadPerson } from "@t3tools/client-runtime/state/thread-access";
import { GuestShareId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState } from "react";

import { useStopGuestSharing } from "../threads/ThreadGuestShare";
import { useMultiplayerAction } from "./useMultiplayer";

/** Ends what one person or link can open. */
export function useRemoveAccess(threadRef: ScopedThreadRef) {
  const run = useMultiplayerAction(threadRef.environmentId);
  const { stopSharing, busy: stopping } = useStopGuestSharing();
  const [removing, setRemoving] = useState(false);
  const remove = async (person: Pick<ThreadPerson, "id" | "endedBy">) => {
    if (person.endedBy !== "thread.access.remove") {
      stopSharing(threadRef, GuestShareId.make(person.id));
      return;
    }
    setRemoving(true);
    await run({ type: "thread.access.remove", id: person.id });
    setRemoving(false);
  };
  return { remove, busy: removing || stopping };
}
