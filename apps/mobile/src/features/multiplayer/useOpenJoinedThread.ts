import { useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { useOpenThread } from "../threads/thread-inspector-navigation";
import { useJoinedThread, useMultiplayerAction } from "./useMultiplayer";

export function useOpenJoinedThread(ref: ScopedThreadRef) {
  const gt = useGT();
  const navigation = useNavigation();
  const openThread = useOpenThread();
  const joined = useJoinedThread(ref);
  const run = useMultiplayerAction(ref.environmentId);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (busy) return;
    setBusy(true);
    const threadId =
      joined ?? (await run({ type: "thread.join", threadId: ref.threadId }))?.threadId;
    setBusy(false);
    if (threadId && navigation.isFocused())
      openThread({ environmentId: ref.environmentId, threadId });
  };
  return {
    label:
      joined === null
        ? gt({ context: "verb, take part in this thread" })`Join`
        : gt`Open your thread`,
    busy,
    onPress: () => void open(),
  };
}
