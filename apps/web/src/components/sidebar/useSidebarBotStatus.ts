import { botOrderTimeMs, sortBotThreads } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useUiStateStore } from "../../uiStateStore";
import { useBotOrderKeyOf } from "../../sidebarBotsStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  botsStatusRetentionEqual,
  isBotActiveInStatusMode,
  partitionBotStatusThreads,
  resolveRetainedBotThreads,
  sidebarBotsThreadKey as threadShellKey,
  type BotsStatusRetentionState,
} from "../../sidebarBots";

const EMPTY_BOT_RETENTION: ReadonlyMap<string, number> = new Map();

export function useSidebarBotStatus(
  {
    unsortedBotThreads,
    activeThreads,
  }: {
    readonly unsortedBotThreads: readonly EnvironmentThreadShell[];
    readonly activeThreads: readonly EnvironmentThreadShell[];
  },
  routeRowThreadKey: string | null,
  botsCollapsed: boolean,
) {
  // Bots retention and dismissal follow the minute clock.
  const nowMinute = useNowMinute();
  const localLastVisitedAtById = useUiStateStore((store) => store.threadLastVisitedAtById);
  const [botsRetention, setBotsRetention] = useState<BotsStatusRetentionState>({
    activeListKey: "",
    retainedUntilByKey: EMPTY_BOT_RETENTION,
  });
  const [botsDismissed, setBotsDismissed] = useState<{
    readonly atMs: number;
    readonly routeThreadKey: string | null;
  } | null>(null);
  if (
    botsDismissed !== null &&
    botsDismissed.routeThreadKey !== null &&
    botsDismissed.routeThreadKey !== routeRowThreadKey
  ) {
    setBotsDismissed({ ...botsDismissed, routeThreadKey: null });
  }
  const parsedNowMinuteMs = Date.parse(`${nowMinute}:00.000Z`);
  const nowMinuteMs = Number.isNaN(parsedNowMinuteMs) ? 0 : parsedNowMinuteMs;
  const orderKeyOf = useBotOrderKeyOf();
  const botThreads = sortBotThreads(
    unsortedBotThreads,
    botOrderTimeMs(unsortedBotThreads, nowMinuteMs),
    orderKeyOf,
  );
  const activeListKey = activeThreads.map(threadShellKey).join("\n");
  const botsStatusPartition = partitionBotStatusThreads({
    members: botThreads,
    getKey: threadShellKey,
    routeThreadKey: routeRowThreadKey,
    expanded: !botsCollapsed,
    nowMs: nowMinuteMs,
    retainedUntilByKey: resolveRetainedBotThreads({
      retention: botsRetention,
      activeListKey,
      nowMs: nowMinuteMs,
    }),
    dismissedAtMs: botsDismissed?.atMs,
    dismissedRouteThreadKey: botsDismissed?.routeThreadKey,
    getLastVisitedAt: (thread, key) =>
      resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAtById[key]),
  });
  const visibleBotThreads = botsStatusPartition.visibleThreads;
  const statusDimmedBotKeys = new Set<string>();
  for (const thread of visibleBotThreads) {
    const key = threadShellKey(thread);
    if (key === routeRowThreadKey) continue;
    const effectiveThread = {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAtById[key]),
    };
    if (!isBotActiveInStatusMode(effectiveThread)) {
      statusDimmedBotKeys.add(key);
    }
  }
  const nextBotsRetention: BotsStatusRetentionState = {
    activeListKey,
    retainedUntilByKey: botsStatusPartition.nextRetainedUntilByKey,
  };
  if (!botsStatusRetentionEqual(botsRetention, nextBotsRetention)) {
    setBotsRetention(nextBotsRetention);
  }
  return {
    botThreads,
    visibleBotThreads,
    statusDimmedBotKeys,
    dismissBotsStatus: () => {
      setBotsRetention((current) =>
        current.retainedUntilByKey.size === 0
          ? current
          : { ...current, retainedUntilByKey: EMPTY_BOT_RETENTION },
      );
      setBotsDismissed({ atMs: Date.now(), routeThreadKey: routeRowThreadKey });
    },
    revealBotsRouteThread: (threadKey: string) => {
      setBotsDismissed((current) =>
        current?.routeThreadKey === threadKey ? { ...current, routeThreadKey: null } : current,
      );
    },
  };
}
