import { memberThreadOf } from "@t3tools/client-runtime/state/multiplayer";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { rememberLeftThread, useMultiplayer } from "~/state/multiplayer";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useMultiplayerAction } from "./useMultiplayerAction";

/** The way into a conversation, which ends in the person's own thread there, and out of it. */
export function useParticipation(threadRef: ScopedThreadRef) {
  const navigate = useNavigate();
  const state = useMultiplayer(threadRef.environmentId);
  const run = useMultiplayerAction(threadRef.environmentId);
  const [busy, setBusy] = useState(false);
  const setJoined = async (joined: boolean) => {
    setBusy(true);
    const { threadId } = threadRef;
    if (!joined && state !== null) {
      const { conversationId } = memberThreadOf(state, threadId);
      if (conversationId !== threadId) rememberLeftThread(threadRef, conversationId);
    }
    const result = await run({ type: "participation.set", threadId, joined });
    setBusy(false);
    if (result?.threadId === undefined || result.threadId === threadId) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ ...threadRef, threadId: result.threadId }),
      replace: true,
    });
  };
  return { busy, join: () => setJoined(true), leave: () => setJoined(false) };
}
