/**
 * foxnet first-class bots: mobile row menu's "Mark as bot" / "Unmark as bot" action, written via
 * `thread.tag.set` (`bot` tag, clearing legacy `group:bots`).
 */
import { useAtomValue } from "@effect/atom-react";
import { isBotThread } from "@t3tools/contracts/botThreads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import { useMemo } from "react";

import { botsEnabledAtom } from "../../state/botsAndTide";
import { buildBotToggleMenuAction, isBotToggleMenuEvent } from "./bot-menu";
import { useMarkBot } from "./useMarkBot";

/**
 * The row menu's first-class bot toggle.
 */
export function useBotMenu(
  thread: EnvironmentThreadShell,
  canChange: boolean,
  onDisableAutoSettle?: () => void,
) {
  const gt = useGT();
  const enabled = useAtomValue(botsEnabledAtom) && canChange;
  const markBot = useMarkBot();
  const isBot = isBotThread(thread.source.tags);
  const actions = useMemo<MenuAction[]>(() => {
    if (!enabled) return [];
    return [
      buildBotToggleMenuAction(isBot, {
        mark: gt`Mark as bot`,
        unmark: gt`Unmark as bot`,
      }),
    ];
  }, [enabled, gt, isBot]);

  const handle = (event: string): boolean => {
    if (!isBotToggleMenuEvent(event)) return false;
    const nextIsBot = !isBot;
    void (async () => {
      if (!(await markBot(thread, nextIsBot))) return;
      if (nextIsBot && thread.autoSettleDisabledAt == null) {
        onDisableAutoSettle?.();
      }
    })();
    return true;
  };
  return { actions, handle };
}
