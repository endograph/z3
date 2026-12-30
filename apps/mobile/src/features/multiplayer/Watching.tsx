import { useAtom, useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ACCESS_ENDED, ACCESS_ENDED_DETAIL } from "@t3tools/client-runtime/state/thread-access";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { threadWatches } from "../../state/threadWatches";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  everythingEndedAtom,
  sharedWithYouAtom,
  useHasOnlyInvitations,
} from "../../state/invitations";

// Search unmounts the section, which should come back as it was.
const sharedWithYouOpenAtom = Atom.make(true).pipe(Atom.keepAlive);

type OpenThread = (thread: EnvironmentThreadShell) => void;

/** The threads other people let this person into, which stand in none of their own lists. */
export function SharedWithYou({ onSelectThread }: { readonly onSelectThread: OpenThread }) {
  const gt = useGT();
  const rows = useAtomValue(sharedWithYouAtom);
  const [open, setOpen] = useAtom(sharedWithYouOpenAtom);
  if (!rows.length) return null;
  return (
    <View className="px-4">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Shared with you`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-11 flex-row items-center gap-2 active:opacity-60"
      >
        <SymbolView name="person.2" size={16} tintColorClassName="accent-foreground-muted" />
        <AppText className="font-t3-medium text-foreground-muted">{gt`Shared with you`}</AppText>
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {open
        ? rows.map(({ thread, environment }) => (
            <View
              key={scopedThreadKey(thread.environmentId, thread.id)}
              className="flex-row items-center"
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => onSelectThread(thread)}
                className="min-h-12 flex-1 flex-row items-center gap-2 py-1.5 active:opacity-60"
              >
                <View className="flex-1">
                  <AppText numberOfLines={1} className="font-t3-medium text-foreground">
                    {thread.title}
                  </AppText>
                  <AppText numberOfLines={1} className="text-xs text-foreground-muted">
                    {environment}
                  </AppText>
                </View>
              </Pressable>
            </View>
          ))
        : null}
    </View>
  );
}

/** What a list says to someone who has only invitations while it has nothing for them. */
export function useNothingShared(): { readonly title: string; readonly detail: string } | null {
  const gt = useGT();
  const m = useMessages();
  const hasOnlyInvitations = useHasOnlyInvitations();
  const hasThreads = useAtomValue(sharedWithYouAtom, (rows) => rows.length > 0);
  const hasEnded = useAtomValue(everythingEndedAtom);
  const hasWatches = useAtomValue(threadWatches.rowsAtom, (rows) => rows.length > 0);
  if (!hasOnlyInvitations || hasThreads || hasWatches) return null;
  return hasEnded
    ? {
        title: m(ACCESS_ENDED),
        detail: m(ACCESS_ENDED_DETAIL),
      }
    : {
        title: gt`Shared with you`,
        detail: gt`Nothing is shared with you here right now.`,
      };
}
