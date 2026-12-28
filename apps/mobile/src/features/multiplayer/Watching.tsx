import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ACCESS_ENDED } from "@t3tools/client-runtime/state/thread-access";
import { watchLabel, watchingLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { IconButton } from "../../components/ui/IconButton";
import { appAtomRegistry } from "../../state/atom-registry";
import { AppText } from "../../components/ui/AppText";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  everythingEndedAtom,
  sharedWithYouAtom,
  useHasOnlyInvitations,
} from "../../state/invitations";
import { threadWatches } from "../../state/threadWatches";

interface ReadThread {
  readonly ref: ScopedThreadRef;
  readonly thread: EnvironmentThreadShell;
  readonly environment: string;
  readonly unread: boolean;
}

type OpenThread = (thread: EnvironmentThreadShell) => void;

export function Watching({ onSelectThread }: { readonly onSelectThread: OpenThread }) {
  const rows = useAtomValue(threadWatches.rowsAtom);
  const m = useMessages();
  return (
    <ReadThreads
      icon="eye"
      label={m(watchingLabel)}
      rows={rows}
      onSelectThread={onSelectThread}
      onUnwatch={(ref) => appAtomRegistry.set(threadWatches.status(ref), "unwatch")}
    />
  );
}

/** The threads other people let this person into, which stand in none of their own lists. */
export function SharedWithYou({ onSelectThread }: { readonly onSelectThread: OpenThread }) {
  const gt = useGT();
  const rows = useAtomValue(sharedWithYouAtom);
  return (
    <ReadThreads
      icon="person.2"
      label={gt`Shared with you`}
      rows={rows}
      initiallyOpen
      onSelectThread={onSelectThread}
    />
  );
}

/** What a list says to someone who has only invitations while it has nothing for them. */
export function useNothingShared(): { readonly title: string; readonly detail: string } | null {
  const gt = useGT();
  const m = useMessages();
  const hasOnlyInvitations = useHasOnlyInvitations();
  const hasThreads = useAtomValue(sharedWithYouAtom, (rows) => rows.length > 0);
  const hasEnded = useAtomValue(everythingEndedAtom);
  if (!hasOnlyInvitations || hasThreads) return null;
  return hasEnded
    ? {
        title: m(ACCESS_ENDED),
        detail: gt`What was shared with you here is no longer open to you. Ask for a new invitation.`,
      }
    : {
        title: gt`Shared with you`,
        detail: gt`Nothing is shared with you here right now.`,
      };
}

function ReadThreads({
  icon,
  label,
  rows,
  initiallyOpen = false,
  onSelectThread,
  onUnwatch,
}: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly rows: ReadonlyArray<ReadThread>;
  readonly initiallyOpen?: boolean;
  readonly onSelectThread: OpenThread;
  readonly onUnwatch?: (ref: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(initiallyOpen);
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
        <SymbolView name={icon} size={16} tintColorClassName="accent-foreground-muted" />
        <AppText className="font-t3-medium text-foreground-muted">{label}</AppText>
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
              {onUnwatch === undefined ? null : (
                <IconButton
                  icon="eye.slash"
                  accessibilityLabel={m(watchLabel(true))}
                  tintColorClassName="accent-foreground-muted"
                  onPress={() => onUnwatch(ref)}
                />
              )}
            </View>
          ))
        : null}
    </View>
  );
}
