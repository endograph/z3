/** Native iOS modal navigation helpers for first-class bot threads (`BotThread` route). */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { StackActions, useNavigation, useRoute } from "@react-navigation/native";
import { useCallback } from "react";

import { startOpeningEnvironmentThread } from "../../state/threads";

export {
  resolveBotModalLinkAction,
  shouldOpenThreadAsBotModal,
  type BotModalLinkAction,
} from "./botThreads";

export interface BotThreadTarget {
  readonly environmentId: string;
  readonly threadId: string;
}

/** Opens a bot thread as a native iOS modal, or swaps in place when already on the Bot layer. */
export function useOpenBotModal() {
  const navigation = useNavigation();
  const route = useRoute();
  return useCallback(
    (target: {
      readonly environmentId: string | EnvironmentId;
      readonly id?: string | ThreadId;
      readonly threadId?: string | ThreadId;
    }) => {
      const environmentId = String(target.environmentId);
      const threadId = String(target.threadId ?? target.id ?? "");
      if (environmentId.length === 0 || threadId.length === 0) return;
      startOpeningEnvironmentThread(EnvironmentId.make(environmentId), ThreadId.make(threadId));
      if (route.name === "BotThread") {
        // Swap the modal's thread in place so the native sheet never dismisses or flickers.
        navigation.setParams({ environmentId, threadId } as never);
      } else {
        navigation.dispatch(StackActions.push("BotThread", { environmentId, threadId }));
      }
    },
    [navigation, route.name],
  );
}
