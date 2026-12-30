import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  exploreSections,
  exploreSummary,
  exploreTitles,
} from "@t3tools/client-runtime/state/explore";
import { useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useHardwareBack } from "../../lib/backHandler";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { exploreAtom } from "../../state/explore";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { sharedEnvironmentsAtom } from "../multiplayer/useMultiplayer";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { openSettings } from "../settings/settings-navigation";

const icons = { environments: "desktopcomputer", people: "person.2", projects: "folder" } as const;

export function ExploreScreen() {
  const gt = useGT();
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  return (
    <SettingsScreen title={gt`Explore`} workspaceRoot>
      {headerOnly ? null : <Directory />}
    </SettingsScreen>
  );
}
function Directory() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const select = useSelectWorkspaceDetail();
  const items = useAtomValue(exploreAtom);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [limit, setLimit] = useState(20);
  const [path, setPath] = useState<string[]>([]);
  const chosen = items.find((item) => item.key === path.at(-1));
  const back = () => setPath((prev) => prev.slice(0, -1));
  const activity = use(NativeWorkspaceTabActivityContext);
  useHardwareBack(Boolean(chosen) && activity?.active !== false, () => {
    back();
    return true;
  });
  const sections = exploreSections(items, query, chosen);
  const memberId = chosen?.memberId;
  const commons = useAtomValue(sharedEnvironmentsAtom);
  const sharedId =
    chosen?.kind === "environments" && commons.has(chosen.environmentId)
      ? chosen.environmentId
      : null;
  return (
    <ScreenScrollView
      key={chosen?.key ?? "root"}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-5 px-5 pt-3 pb-36"
    >
      {chosen ? (
        <View className="gap-1">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Back`}
            onPress={back}
            className="min-h-11 flex-row items-center gap-1"
          >
            <SymbolView name="chevron.left" size={14} tintColorClassName="accent-primary" />
            <AppText className="text-base text-primary">{gt`Back`}</AppText>
          </Pressable>
          <AppText className="text-2xl font-semibold text-foreground">{chosen.name}</AppText>
          <AppText className="text-sm text-foreground-muted">{exploreSummary(chosen, m)}</AppText>
          {memberId ? (
            <Pressable
              accessibilityRole="button"
              className="min-h-11 justify-center"
              onPress={() =>
                navigation.navigate("MemberProfile", {
                  memberId,
                  environmentId: chosen.environmentId,
                })
              }
            >
              <AppText className="text-base text-primary">{gt`View profile`}</AppText>
            </Pressable>
          ) : null}
          {sharedId !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt({ context: "verb, lets people into a commons" })`Share`}
              className="min-h-11 flex-row items-center gap-2"
              onPress={() => navigation.navigate("ShareCommons", { environmentId: sharedId })}
            >
              <SymbolView name="person.badge.plus" size={16} tintColorClassName="accent-primary" />
              <AppText className="text-base text-primary">
                {gt({ context: "verb, lets people into a commons" })`Share`}
              </AppText>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View className="flex-row items-center gap-2 rounded-xl bg-grouped-card px-3">
          <SymbolView
            name="magnifyingglass"
            size={17}
            tintColorClassName="accent-foreground-muted"
          />
          <AppTextInput
            accessibilityLabel={gt`Search`}
            clearButtonMode="while-editing"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={gt`Search`}
            value={query}
            onChangeText={setQuery}
            className="min-h-11 flex-1 border-0 bg-transparent px-0 text-base text-foreground"
          />
        </View>
      )}
      {sections.map(({ kind, items: entries }) => (
        <View key={kind} className="gap-2">
          <AppText className="text-sm font-medium text-foreground-muted">
            {m(exploreTitles[kind])} · {entries.length}
          </AppText>
          <View className="overflow-hidden rounded-2xl bg-grouped-card">
            {entries
              .slice(0, expanded.includes(kind) || query.trim() ? undefined : 4)
              .map((item) => (
                <Pressable
                  accessibilityRole="button"
                  key={item.key}
                  accessibilityLabel={item.name + ", " + exploreSummary(item, m)}
                  onPress={() => {
                    setLimit(20);
                    setPath((prev) => [...prev, item.key]);
                  }}
                  className="flex-row items-center gap-3 px-4 py-3 active:opacity-60"
                >
                  <SymbolView
                    name={icons[kind]}
                    size={19}
                    tintColorClassName="accent-foreground-muted"
                  />
                  <View className="flex-1 gap-0.5">
                    <AppText numberOfLines={1} className="text-base font-medium text-foreground">
                      {item.name}
                    </AppText>
                    <AppText className="text-sm text-foreground-muted">
                      {exploreSummary(item, m)}
                    </AppText>
                  </View>
                  <SymbolView
                    name="chevron.right"
                    size={13}
                    tintColorClassName="accent-foreground-muted"
                  />
                </Pressable>
              ))}
            {!query.trim() && entries.length > 4 && !expanded.includes(kind) ? (
              <Pressable
                accessibilityRole="button"
                className="min-h-11 justify-center px-4"
                onPress={() => setExpanded((prev) => [...prev, kind])}
              >
                <AppText className="text-base text-primary">{gt`Show more`}</AppText>
              </Pressable>
            ) : null}
          </View>
        </View>
      ))}
      {chosen ? (
        <View className="gap-2">
          <AppText className="text-sm font-medium text-foreground-muted">{gt`Threads`}</AppText>
          {chosen.rows.length === 0 ? (
            <AppText className="text-foreground-muted">{gt`No threads`}</AppText>
          ) : (
            chosen.rows.slice(0, limit).map(({ thread }) => (
              <Pressable
                key={thread.id}
                accessibilityRole="button"
                className="min-h-11 justify-center"
                onPress={() =>
                  select({
                    name: "Thread",
                    params: { environmentId: thread.environmentId, threadId: thread.id },
                  })
                }
              >
                <AppText className="text-base text-foreground">
                  {thread.title || gt`Untitled thread`}
                </AppText>
              </Pressable>
            ))
          )}
          {chosen.rows.length > limit ? (
            <Pressable
              accessibilityRole="button"
              className="min-h-11 justify-center"
              onPress={() => setLimit((n) => n + 20)}
            >
              <AppText className="text-base text-primary">{gt`Show more`}</AppText>
            </Pressable>
          ) : null}
        </View>
      ) : sections.length === 0 ? (
        <AppText className="text-foreground-muted">{gt`No results`}</AppText>
      ) : null}
      <Pressable
        accessibilityRole="button"
        className="min-h-11 justify-center"
        onPress={() => openSettings(navigation, "SettingsEnvironments")}
      >
        <AppText className="text-base text-primary">{gt`Manage environments`}</AppText>
      </Pressable>
    </ScreenScrollView>
  );
}
