import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useJoinedThread } from "~/state/threadFollows";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useMultiplayerAction } from "./useMultiplayerAction";

/** Opens this person's own thread beside someone else's, which joining makes the first time. */
export function useJoinThread(threadRef: ScopedThreadRef) {
  const navigate = useNavigate();
  const run = useMultiplayerAction(threadRef.environmentId);
  const joined = useJoinedThread(threadRef);
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true);
    const threadId =
      joined ?? (await run({ type: "thread.join", threadId: threadRef.threadId }))?.threadId;
    setBusy(false);
    if (threadId === undefined) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ ...threadRef, threadId }),
    });
  };
  return { busy, hasJoined: joined !== null, join };
}
