import { SettingsSelectRow } from "../settings/components/SettingsSelectRow";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  applyFilter,
  defaultFilter,
  filterChoices,
  removeWorkspace,
  workspaceSaveState,
  workspaceMenus,
  type ThreadFilter,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";

import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { sharedEnvironmentsAtom } from "../multiplayer/useMultiplayer";
import { useThreadWorkspaces } from "./home-list-options";
import { useHomeThreadFilters } from "./useHomeThreadFilters";

function Option({
  label,
  detail,
  selected,
  onPress,
}: {
  label: string;
  detail?: string | undefined;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      className="min-h-12 grow shrink flex-row items-center gap-3 px-4 py-2 active:bg-card-alt"
    >
      <SymbolView
        name={selected ? "checkmark.circle.fill" : "circle"}
        size={21}
        tintColorClassName={selected ? "accent-primary-text" : "accent-foreground-muted"}
      />
      <View className="flex-1">
        <AppText className="text-base text-foreground">{label}</AppText>
        {detail ? <AppText className="text-sm text-foreground-muted">{detail}</AppText> : null}
      </View>
    </Pressable>
  );
}
export function ThreadFiltersScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { list, filter, update } = useThreadWorkspaces();
  const { projects, environments } = useHomeThreadFilters();
  const choices = filterChoices(environments, projects, useAtomValue(sharedEnvironmentsAtom));
  const [draft, setDraft] = useState(filter);
  const [name, setName] = useState<string | null>(null);
  const insets = useSafeAreaInsets();
  const labels = {
    me: gt`Me`,
    everyone: gt`Everyone`,
    allProjects: gt`All projects`,
    allEnvironments: gt`All environments`,
  };
  const menus = workspaceMenus(draft, choices, labels);
  const { nameTaken, canSave, canApply, suggestion, resolvedName } = workspaceSaveState(
    list,
    draft,
    name,
    menus,
  );
  const rows = [
    [gt`Users`, menus.users],
    [gt`Environments`, menus.environments],
    [gt`Projects`, menus.projects],
  ] as const;
  const apply = () => {
    void update(applyFilter(list, draft, resolvedName));
    navigation.goBack();
  };
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <AppBar
        title={gt`Filter threads`}
        onClose={() => navigation.goBack()}
        actions={[
          {
            accessibilityLabel: gt`Reset`,
            icon: "arrow.clockwise",
            onPress: () => {
              setDraft(defaultFilter);
              setName(null);
            },
          },
        ]}
      />
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-4"
        keyboardShouldPersistTaps="handled"
      >
        <View className="gap-2">
          <View className="overflow-hidden rounded-2xl bg-card">
            {rows.map(([label, menu], index) => (
              <SettingsSelectRow
                key={label}
                label={label}
                value={menu.value}
                borderTop={index > 0}
                actions={menu.items.map(({ id, title, on }) => ({
                  id,
                  title,
                  state: on ? "on" : "off",
                  attributes: { keepsMenuPresented: id !== "all" },
                }))}
                onSelect={(id) => setDraft((current) => menu.select(id, current))}
              />
            ))}
          </View>
          {draft.users.includes("me") ? (
            <AppText className="px-3 text-sm text-foreground-muted">{gt`Includes threads you watch`}</AppText>
          ) : null}
        </View>
      </ScreenScrollView>
      <View
        className="gap-2 border-t border-border-subtle px-4 pt-2"
        style={{ paddingBottom: Math.max(12, insets.bottom) }}
      >
        {name === null ? (
          <Button
            label={gt`Save as workspace`}
            icon="plus"
            tone="text"
            fullWidth
            disabled={!canSave}
            onPress={() => setName("")}
          />
        ) : (
          <View className="flex-row items-center">
            <TextInput
              accessibilityLabel={gt`Workspace name`}
              placeholder={suggestion}
              className="min-h-12 flex-1 rounded-xl bg-card px-3 text-base text-foreground"
              value={name}
              onChangeText={setName}
            />
            <Button label={gt`Cancel`} tone="text" onPress={() => setName(null)} />
          </View>
        )}
        {nameTaken ? <AppText className="text-danger">{gt`Name already in use`}</AppText> : null}
        <Button label={gt`Apply`} tone="primary" fullWidth disabled={!canApply} onPress={apply} />
      </View>
    </KeyboardAvoidingView>
  );
}
export function WorkspacesScreen() {
  const gt = useGT();
  const tabs = useWorkspaceTabControls();
  const { list, index, update } = useThreadWorkspaces();
  const navigation = useNavigation();
  const choose = (filter: ThreadFilter) => {
    void update(applyFilter(list, filter));
    tabs?.dispatch({ type: "select", tab: "threads" });
    rootNavigationRef.dispatch(StackActions.popTo("Home", undefined, { merge: true }));
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Workspaces`} onClose={() => navigation.goBack()} />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-4 pt-4 pb-32"
      >
        <View className="overflow-hidden rounded-2xl bg-card">
          <Option
            label={gt`Default`}
            detail={gt`Me · All projects · All environments`}
            selected={index === 0}
            onPress={() => choose(defaultFilter)}
          />
          {list.saved?.map(({ name, filter }, i) => (
            <View className="flex-row items-center" key={name}>
              <View className="flex-1">
                <Option label={name} selected={index === i + 1} onPress={() => choose(filter)} />
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Delete ${{ name }}`}
                className="size-12 items-center justify-center"
                onPress={() => void update(removeWorkspace(list, i))}
              >
                <SymbolView name="trash" size={17} tintColorClassName="accent-foreground-muted" />
              </Pressable>
            </View>
          ))}
        </View>
        <AppText className="px-3 text-sm text-foreground-muted">{gt`Save filters from Chats, then swipe the title to switch workspaces.`}</AppText>
      </ScreenScrollView>
    </View>
  );
}
