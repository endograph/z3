import { SettingsSelectRow } from "../settings/components/SettingsSelectRow";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  filterChoices,
  workspaceSaveState,
  editableGroups,
  addFilterGroup,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";

import { sharedEnvironmentsAtom } from "../multiplayer/useMultiplayer";
import { useThreadWorkspaces } from "./home-list-options";
import { useHomeThreadFilters } from "./useHomeThreadFilters";
import { WorkspaceList } from "./WorkspaceList";

export function ThreadFiltersScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { list, filter, update } = useThreadWorkspaces();
  const { projects, environments } = useHomeThreadFilters();
  const choices = filterChoices(environments, projects, useAtomValue(sharedEnvironmentsAtom));
  const [groups, setGroups] = useState(() => editableGroups(filter));
  const [name, setName] = useState<string | null>(null);
  const insets = useSafeAreaInsets();
  const labels = {
    me: gt`Me`,
    everyone: gt`Everyone`,
    allProjects: gt`All projects`,
    allEnvironments: gt`All environments`,
  };
  const {
    apply: applyDraft,
    sections,
    nameTaken,
    canSave,
    canApply,
    suggestion,
  } = workspaceSaveState(list, groups, name, choices, labels);
  const fields = [gt`Users`, gt`Environments`, gt`Projects`] as const;
  const apply = () => {
    void update(applyDraft());
    navigation.goBack();
  };
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <AppBar
        title={gt`Filter threads`}
        onClose={() => navigation.goBack()}
        actions={[
          // iOS opens them from Tide.
          ...(Platform.OS === "android"
            ? [
                {
                  accessibilityLabel: gt`Workspaces`,
                  icon: "square.grid.2x2" as const,
                  onPress: () => navigation.navigate("Workspaces"),
                },
              ]
            : []),
          {
            accessibilityLabel: gt`Reset`,
            icon: "arrow.clockwise",
            onPress: () => {
              setGroups(editableGroups());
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
        {sections.map(({ key, rows, includesMe, remove }, i) => (
          <View key={key} className="gap-2">
            {i > 0 ? (
              <View className="flex-row items-center gap-3 px-3">
                <View className="h-px flex-1 bg-border-subtle" />
                <AppText className="text-sm font-semibold text-foreground-muted">{gt`OR`}</AppText>
                <View className="h-px flex-1 bg-border-subtle" />
              </View>
            ) : null}
            <View className="overflow-hidden rounded-2xl bg-card">
              {rows.map((menu, index) => (
                <SettingsSelectRow
                  key={fields[index]!}
                  label={fields[index]!}
                  value={menu.value}
                  borderTop={index > 0}
                  actions={menu.items.map(({ id, title, on, offline }) => ({
                    id,
                    title,
                    ...(offline ? { subtitle: gt({ context: "connection status" })`Offline` } : {}),
                    state: on ? "on" : "off",
                    attributes: { keepsMenuPresented: id !== "all" },
                  }))}
                  onSelect={(id) => setGroups(menu.select(id))}
                />
              ))}
            </View>
            <View className="flex-row items-center px-3">
              <View className="flex-1">
                {includesMe ? (
                  <AppText className="text-sm text-foreground-muted">{gt`Includes threads you watch`}</AppText>
                ) : null}
              </View>
              {sections.length > 1 ? (
                <Button
                  label={gt`Remove group`}
                  size="compact"
                  tone="text"
                  onPress={() => setGroups(remove)}
                />
              ) : null}
            </View>
          </View>
        ))}
        <Button
          label={gt`Add OR group`}
          icon="plus"
          tone="text"
          onPress={() => setGroups(addFilterGroup)}
        />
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
  const navigation = useNavigation();
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Workspaces`} onClose={() => navigation.goBack()} />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="px-4 pt-4 pb-32"
      >
        <View className="overflow-hidden rounded-2xl bg-card">
          <WorkspaceList />
        </View>
      </ScreenScrollView>
    </View>
  );
}
