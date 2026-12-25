/**
 * foxnet first-class bots: mobile row menu's "Mark as bot" / "Unmark as bot" action, written via
 * `thread.tag.set` (`bot` tag, clearing legacy `group:bots`).
 */
import { isBotThread, planBotTagChanges } from "@t3tools/contracts/botThreads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import { useMemo } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildBotToggleMenuAction, isBotToggleMenuEvent } from "./bot-menu";

/**
 * The row menu's first-class bot toggle.
 * Online only: `setTag` is optimistic, and a failed write rolls back.
 */
export function useBotMenu(
  thread: EnvironmentThreadShell,
  enabled: boolean,
  onDisableAutoSettle?: () => void,
) {
  const gt = useGT();
  const setTag = useAtomCommand(threadEnvironment.setTag, { reportFailure: false });
  const tags = thread.source.tags;
  const isBot = isBotThread(tags);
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
    const changes = planBotTagChanges(tags, nextIsBot);
    void (async () => {
      for (const change of changes) {
        const result = await setTag({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, tag: change.tag, tagged: change.tagged },
        });
        if (result._tag !== "Success") {
          Dialog.alert(
            gt`Could not update bot status`,
            gt`The thread's server didn't accept the change. Try again when it's connected.`,
          );
          return;
        }
      }
      if (nextIsBot && thread.autoSettleDisabledAt == null) {
        onDisableAutoSettle?.();
      }
    })();
    return true;
  };
  return { actions, handle };
}
