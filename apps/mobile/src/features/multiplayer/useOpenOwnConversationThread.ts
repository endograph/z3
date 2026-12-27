import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { moveComposerDraftContent } from "../../state/use-composer-drafts";
import { useOwnConversationThread } from "./useMultiplayer";

/**
 * A first message in another person's thread gives this person their own thread in the
 * conversation. The open screen goes on there, in place, with what is typed meanwhile.
 */
export function useOpenOwnConversationThread(ref: ScopedThreadRef | null) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const own = useOwnConversationThread(ref);
  const open = useEffectEvent(() => {
    if (ref === null || own === null) return;
    moveComposerDraftContent(
      scopedThreadKey(ref.environmentId, ref.threadId),
      scopedThreadKey(ref.environmentId, own),
    );
    navigation.setParams({ threadId: String(own) } as never);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- points the open route at this person's own thread once the server has made it
  useEffect(() => {
    if (focused && own !== null) open();
  }, [focused, own]);
}
