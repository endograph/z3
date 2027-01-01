import { planBotTagChanges } from "@t3tools/contracts/botThreads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * Marks or unmarks a thread as a bot, and says whether the server took it.
 * Online only: `setTag` is optimistic, and a failed write rolls back.
 */
export function useMarkBot() {
  const gt = useGT();
  const setTag = useAtomCommand(threadEnvironment.setTag, { reportFailure: false });
  return async (thread: EnvironmentThreadShell, isBot: boolean): Promise<boolean> => {
    for (const change of planBotTagChanges(thread.source.tags, isBot)) {
      const result = await setTag({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, tag: change.tag, tagged: change.tagged },
      });
      if (result._tag !== "Success") {
        Dialog.alert(
          gt`Could not update bot status`,
          gt`The thread's server didn't accept the change. Try again when it's connected.`,
        );
        return false;
      }
    }
    return true;
  };
}
