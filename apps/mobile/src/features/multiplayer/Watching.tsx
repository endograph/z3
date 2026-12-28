import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { watchLabel, watchingLabel } from "@t3tools/client-runtime/state/thread-watches";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { IconButton } from "../../components/ui/IconButton";
import { appAtomRegistry } from "../../state/atom-registry";
import { AppText } from "../../components/ui/AppText";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { threadWatches } from "../../state/threadWatches";

export function Watching({
  onSelectThread,
}: {
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const rows = useAtomValue(threadWatches.rowsAtom);
  const [open, setOpen] = useState(false);
  const m = useMessages();
  const gt = useGT();
  if (!rows.length) return null;
  const count = rows.filter((row) => row.unread).length;
  return (
    <View className="px-4">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-11 flex-row items-center gap-2 active:opacity-60"
      >
        <SymbolView name="eye" size={16} tintColorClassName="accent-foreground-muted" />
        <AppText className="font-t3-medium text-foreground-muted">{m(watchingLabel)}</AppText>
        {count ? (
          <AppText className="font-t3-medium text-adaptive-emerald-700-300">{count}</AppText>
        ) : null}
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {open
        ? rows.map(({ ref, thread, environment, unread }) => (
            <View
              key={scopedThreadKey(thread.environmentId, thread.id)}
              className="flex-row items-center"
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => onSelectThread(thread)}
                className="min-h-12 flex-1 flex-row items-center gap-2 py-1.5 active:opacity-60"
              >
                <View className="w-4 items-center">
                  {unread ? (
                    <View
                      accessible
                      accessibilityLabel={gt`Unread`}
                      className="size-2 rounded-full bg-adaptive-emerald-600-400"
                    />
                  ) : null}
                </View>
                <View className="flex-1">
                  <AppText numberOfLines={1} className="font-t3-medium text-foreground">
                    {thread.title}
                  </AppText>
                  <AppText numberOfLines={1} className="text-xs text-foreground-muted">
                    {environment}
                  </AppText>
                </View>
              </Pressable>
              <IconButton
                icon="eye.slash"
                accessibilityLabel={m(watchLabel(true))}
                tintColorClassName="accent-foreground-muted"
                onPress={() => appAtomRegistry.set(threadWatches.status(ref), "unwatch")}
              />
            </View>
          ))
        : null}
    </View>
  );
}
