import { useGT } from "gt-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { type EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useEffect, useRef, useState } from "react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { readLocalApi } from "../../localApi";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useSidebarBotStatus } from "./useSidebarBotStatus";
import { moveSidebarBot, useSidebarBots } from "../../sidebarBotsStore";
import type { ThreadMoveDestination } from "@t3tools/client-runtime/state/thread-order";
import { type MoveBot } from "./SidebarBotSorting";
import { readEnvironmentSupportsAutoSettleOptOut } from "../../state/entities";
import { threadTriagePermitted } from "../../state/use-orchestration-command";
import { readEnvironmentScope } from "../../state/session";
import { useStableCallback } from "../../hooks/useStableCallback";
import { sidebarBotsThreadKey as threadShellKey } from "../../sidebarBots";

export function useSidebarBotActions({
  botThreads,
  serverConfigs,
  dismissBotsStatus,
  revealBotsRouteThread,
  navigateToThread,
  botsCollapsed,
  toggleBotsCollapsed,
  setThreadsBot,
  unpinThread,
  unsettleThread,
  setThreadAutoSettle,
}: Pick<
  ReturnType<typeof useThreadActions>,
  "unpinThread" | "unsettleThread" | "setThreadAutoSettle"
> &
  Pick<
    ReturnType<typeof useSidebarBotStatus>,
    "dismissBotsStatus" | "revealBotsRouteThread" | "botThreads"
  > & {
    serverConfigs: ReadonlySet<EnvironmentId>;
    navigateToThread: (ref: ScopedThreadRef) => void;
    botsCollapsed: boolean;
    toggleBotsCollapsed: () => void;
    setThreadsBot: ReturnType<typeof useSidebarBots>["setThreadsBot"];
  }) {
  const gt = useGT();
  const [addingBot, setAddingBot] = useState(false);
  const disableAutoSettleForThreads = useStableCallback(
    (threadsToDisable: readonly EnvironmentThreadShell[]) => {
      for (const thread of threadsToDisable) {
        if (
          thread.autoSettleDisabledAt == null &&
          readEnvironmentSupportsAutoSettleOptOut(thread.environmentId) &&
          threadTriagePermitted(thread.environmentId)
        ) {
          void setThreadAutoSettle(scopeThreadRef(thread.environmentId, thread.id), false);
        }
      }
    },
  );
  const autoSettleProtectedKeysRef = useRef<Set<string>>(new Set());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-shot server sync disabling auto-settle for standing bot threads
  useEffect(() => {
    const toDisable: EnvironmentThreadShell[] = [];
    for (const thread of botThreads) {
      const key = threadShellKey(thread);
      if (autoSettleProtectedKeysRef.current.has(key)) continue;
      if (
        !readEnvironmentSupportsAutoSettleOptOut(thread.environmentId) ||
        !threadTriagePermitted(thread.environmentId)
      ) {
        continue;
      }
      autoSettleProtectedKeysRef.current.add(key);
      if (thread.autoSettleDisabledAt == null) toDisable.push(thread);
    }
    if (toDisable.length > 0) disableAutoSettleForThreads(toDisable);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a server that connects later says only then what it supports
  }, [botThreads, disableAutoSettleForThreads, serverConfigs]);
  const handleToggleBotsCollapsed = useStableCallback(() => {
    if (!botsCollapsed) dismissBotsStatus();
    toggleBotsCollapsed();
  });
  const navigateToThreadStable = useStableCallback(navigateToThread);
  const handleSelectBotThread = useStableCallback((threadRef: ScopedThreadRef) => {
    revealBotsRouteThread(scopedThreadKey(threadRef));
    navigateToThreadStable(threadRef);
  });
  const handleMoveBot: MoveBot = useStableCallback(
    (threadKey: string, destination: ThreadMoveDestination) =>
      moveSidebarBot(botThreads, threadKey, destination),
  );
  const markThreadsBotWithSideEffects = useStableCallback(
    (threadsToUpdate: readonly EnvironmentThreadShell[], nextIsBot: boolean) => {
      if (threadsToUpdate.length === 0) return;
      setThreadsBot(threadsToUpdate.map(threadShellKey), nextIsBot);
      if (!nextIsBot) return;
      for (const thread of threadsToUpdate) {
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        if (
          thread.pinnedAt != null &&
          readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
        ) {
          void unpinThread(ref);
        }
        if (
          thread.settledOverride === "settled" &&
          serverConfigs.has(thread.environmentId) &&
          threadTriagePermitted(thread.environmentId)
        ) {
          void unsettleThread(ref);
        }
      }
      disableAutoSettleForThreads(threadsToUpdate);
    },
  );
  const handleBotsHeaderContextMenu = useStableCallback(
    (position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              {
                id: "toggle-collapse",
                label: botsCollapsed ? gt`Expand Bots` : gt`Collapse Bots`,
              },
              { id: "add-bot", label: gt`Add a new bot` },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (clicked.value === "toggle-collapse") handleToggleBotsCollapsed();
        else setAddingBot(true);
      })();
    },
  );

  // A bulk menu can outlive a render. Keep its original selection and configuration.
  const toggleSelectedBots = (
    threadKeys: string[],
    selectedThreads: readonly EnvironmentThreadShell[],
    allSelectedBots: boolean,
  ) => {
    setThreadsBot(threadKeys, !allSelectedBots);
    if (!allSelectedBots) {
      for (const thread of selectedThreads) {
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        if (
          thread.pinnedAt != null &&
          readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
        ) {
          void unpinThread(ref);
        }
        if (
          thread.settledOverride === "settled" &&
          serverConfigs.has(thread.environmentId) &&
          threadTriagePermitted(thread.environmentId)
        ) {
          void unsettleThread(ref);
        }
        if (
          thread.autoSettleDisabledAt == null &&
          readEnvironmentSupportsAutoSettleOptOut(thread.environmentId) &&
          threadTriagePermitted(thread.environmentId)
        ) {
          void setThreadAutoSettle(ref, false);
        }
      }
    }
  };
  return {
    toggleSelectedBots,
    navigateToThreadStable,
    handleMoveBot,
    markThreadsBotWithSideEffects,
    header: {
      onToggle: handleToggleBotsCollapsed,
      onSelectThread: handleSelectBotThread,
      onMove: handleMoveBot,
      onContextMenu: handleBotsHeaderContextMenu,
    },
    add: {
      open: addingBot,
      onOpenChange: setAddingBot,
      onAdd: (thread: EnvironmentThreadShell) => markThreadsBotWithSideEffects([thread], true),
    },
  };
}
