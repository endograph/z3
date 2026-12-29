import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { joinedThreadAtom } from "../../state/threadSharing.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ReadOnlyComposerBar } from "../thread/ReadOnlyComposerBar.tsx";
import { runMultiplayerAction } from "./useMultiplayerAction.ts";

export function JoinBar({
  threadRef,
  name,
  onOpen,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly name: string;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const joined = useAtomValue(joinedThreadAtom(threadRef));
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    const threadId =
      joined ??
      (
        await runMultiplayerAction(threadRef.environmentId, {
          type: "thread.join",
          threadId: threadRef.threadId,
        })
      )?.threadId;
    setBusy(false);
    if (threadId) onOpen({ ...threadRef, threadId });
  };
  return (
    <ReadOnlyComposerBar>
      <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text fontSize={14} fontWeight="bold" color={theme.foreground} numberOfLines={1}>
          {name}
        </Text>
        <Text fontSize={12} color={theme.secondary}>
          {m(msg("Read-only"))}
        </Text>
      </View>
      <Button
        compact
        tone="primary"
        disabled={busy}
        label={
          joined === null
            ? m(msg({ context: "verb, take part in this thread" })`Join`)
            : m(msg("Open your thread"))
        }
        onPress={() => void open()}
      />
    </ReadOnlyComposerBar>
  );
}
