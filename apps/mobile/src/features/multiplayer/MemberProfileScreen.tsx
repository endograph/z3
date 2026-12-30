import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import {
  createMemberProfile,
  watchingLabel,
  type MemberProfileRef,
} from "@t3tools/client-runtime/state/thread-watches";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentThreadShells, multiplayerEnvironment } from "../../state/threads";
import { threadWatches } from "../../state/threadWatches";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
const profileAtom = createMemberProfile({
  connectedEnvironmentIdsAtom,
  ...multiplayerEnvironment,
  graphAtom: multiplayerEnvironment.follows.graphAtom,
  shellAtom: environmentThreadShells.visibleThreadShellAtom,
  watches: threadWatches.rowsAtom,
});
export function MemberProfileScreen({ route }: StaticScreenProps<MemberProfileRef>) {
  const gt = useGT();
  const m = useMessages();
  const select = useSelectWorkspaceDetail();
  const person = useAtomValue(profileAtom(route.params));
  const groups = person
    ? ([
        [m(watchingLabel), person.watching],
        [gt`Followed threads`, person.links],
        [gt`Shared threads`, person.shared],
      ] as const)
    : [];
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={person?.handle ?? gt`People`} />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="px-4 pt-4 pb-32 gap-6"
      >
        {groups.map(([title, items]) => (
          <View key={title} className="gap-2">
            <AppText className="px-3 text-sm font-t3-semibold text-foreground-muted">
              {title} · {items.length}
            </AppText>
            <View className="overflow-hidden rounded-2xl bg-card">
              {items.map((row) => (
                <Pressable
                  accessibilityRole="button"
                  key={row.key}
                  className="flex-row items-center gap-3 px-4 py-3 min-h-12 active:opacity-60"
                  onPress={() => select({ name: "Thread", params: row.ref })}
                >
                  <View className="flex-1">
                    <AppText className="text-base text-foreground">
                      {row.title || gt`Untitled thread`}
                    </AppText>
                    {"detail" in row ? (
                      <AppText className="text-sm text-foreground-muted">↳ {row.detail}</AppText>
                    ) : null}
                  </View>
                  <SymbolView
                    name="chevron.right"
                    size={14}
                    tintColorClassName="accent-foreground-muted"
                  />
                </Pressable>
              ))}
            </View>
          </View>
        ))}
      </ScreenScrollView>
    </View>
  );
}
