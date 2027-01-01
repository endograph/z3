import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  filterSearchableThreads,
  threadTitleMatchesQuery,
} from "@t3tools/client-runtime/state/thread-search";
import { isBotThread } from "@t3tools/contracts/botThreads";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { botsEnabledAtom } from "../../state/botsAndTide";
import { useDestinationThreadShells, useProjects } from "../../state/entities";
import { environmentIdentitiesAtom, threadListEnvironmentsAtom } from "../../state/presentation";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMyThreads } from "../multiplayer/useMultiplayer";
import { useMarkBot } from "./useMarkBot";

/** This person's threads that they may mark as a bot here. */
function useBotChoices(): readonly EnvironmentThreadShell[] {
  const permissions = useAtomValue(threadRowPermissionsAtom);
  return filterSearchableThreads(useMyThreads(useDestinationThreadShells())).filter((thread) => {
    const { canOperateThread, triageOnly } =
      permissions.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
    return thread.archivedAt === null && canOperateThread && !triageOnly;
  });
}

/** Stands above the threads until this person has a bot. */
export function AddBotRow({ pane }: { readonly pane: "screen" | "sidebar" }) {
  const gt = useGT();
  const navigation = useNavigation();
  const enabled = useAtomValue(botsEnabledAtom);
  const choices = useBotChoices();
  if (!enabled || choices.length === 0) return null;
  if (choices.some((thread) => isBotThread(thread.source.tags))) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Add a bot`}
      onPress={() => navigation.navigate("AddBot")}
      className={cn(
        "min-h-11 flex-row items-center gap-2 active:opacity-60",
        pane === "sidebar" ? "px-3" : "px-5",
      )}
    >
      <SymbolView name="plus" size={14} tintColorClassName="accent-foreground-muted" />
      <AppText className="font-t3-medium text-foreground-muted">{gt`Add a bot`}</AppText>
    </Pressable>
  );
}

export function AddBotSheet() {
  const gt = useGT();
  const navigation = useNavigation();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const markBot = useMarkBot();
  const setAutoSettle = useAtomCommand(threadEnvironment.setAutoSettle, { reportFailure: false });
  const { autoSettleOptOutEnvironmentIds } = useAtomValue(threadListEnvironmentsAtom);
  const identities = useAtomValue(environmentIdentitiesAtom);
  const projectNames = new Map(
    useProjects().map((project) => [
      scopedProjectKey(project.environmentId, project.id),
      project.title,
    ]),
  );
  const choices = useBotChoices()
    .filter(
      (thread) => !isBotThread(thread.source.tags) && threadTitleMatchesQuery(thread.title, search),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const close = () => navigation.goBack();
  const pick = async (thread: EnvironmentThreadShell) => {
    setBusy(true);
    const marked = await markBot(thread, true);
    setBusy(false);
    if (!marked) return;
    if (
      thread.autoSettleDisabledAt == null &&
      autoSettleOptOutEnvironmentIds.has(thread.environmentId)
    ) {
      void setAutoSettle({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, enabled: false },
      });
    }
    close();
  };
  return (
    <>
      <SheetHeader title={gt`Add a bot`} onCancel={close} dismissDisabled={busy} />
      <ScreenContent>
        <LegendList
          renderScrollComponent={NativeScrollView}
          extraData={{ busy, identities, projectNames }}
          estimatedItemSize={72}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 48 }}
          data={choices}
          keyExtractor={(item) => scopedThreadKey(item.environmentId, item.id)}
          ListHeaderComponent={
            <View className="gap-3 py-3">
              <AppText className="text-sm text-foreground-secondary">
                <T>Bots get an avatar and are pinned to the top for easy access.</T>
              </AppText>
              <AppTextInput
                accessibilityLabel={gt`Search threads`}
                placeholder={gt`Search threads`}
                value={search}
                onChangeText={setSearch}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-h-12 rounded-xl bg-subtle px-4 text-base"
              />
            </View>
          }
          ListEmptyComponent={
            <AppText className="py-4 text-center text-foreground-muted">{gt`No matching threads`}</AppText>
          }
          renderItem={({ item }) => (
            <ListActionRow
              icon="plus"
              label={item.title || gt`Untitled thread`}
              description={[
                projectNames.get(scopedProjectKey(item.environmentId, item.projectId)),
                identities.find((entry) => entry.environmentId === item.environmentId)?.label,
              ]
                .filter(Boolean)
                .join(" · ")}
              disabled={busy}
              onPress={() => void pick(item)}
            />
          )}
        />
      </ScreenContent>
    </>
  );
}
