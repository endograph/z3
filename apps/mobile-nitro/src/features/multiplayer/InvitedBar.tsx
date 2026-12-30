import { useAtomValue } from "@effect/atom-react";
import { watchLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadWatches } from "../../state/threadWatches.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ReadOnlyComposerBar } from "../thread/ReadOnlyComposerBar.tsx";

/** Stands where the composer would in a thread this person was invited to. */
export function InvitedBar({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const m = useMessages();
  const watching = useAtomValue(threadWatches.status(threadRef));
  return (
    <ReadOnlyComposerBar>
      <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text fontSize={14} fontWeight="bold" color={theme.foreground}>
          {m(msg("Shared with you"))}
        </Text>
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {m(msg("You can read this thread, not write in it."))}
        </Text>
      </View>
      {watching === null ? null : (
        <Button
          compact
          label={m(watchLabel(watching))}
          onPress={() =>
            appAtomRegistry.set(threadWatches.status(threadRef), watching ? "unwatch" : "watch")
          }
        />
      )}
    </ReadOnlyComposerBar>
  );
}
