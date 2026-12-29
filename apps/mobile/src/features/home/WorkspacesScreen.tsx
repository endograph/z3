import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  applyFilter,
  defaultFilter,
  filterChoices,
  removeWorkspace,
  workspaceSaveState,
  toggleChoice,
  type ThreadFilter,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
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
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="gap-2">
      <AppText className="px-3 text-sm font-semibold text-foreground-muted">{title}</AppText>
      <View className="overflow-hidden rounded-2xl bg-card">{children}</View>
    </View>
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
  const { nameTaken, canSave, canApply } = workspaceSaveState(list, draft, name);
  const toggleUser = (key: string) => setDraft({ ...draft, users: toggleChoice(draft.users, key) });
  const apply = () => {
    void update(applyFilter(list, draft, name ?? undefined));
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
        <Section title={gt`Users`}>
          <Option
            label={gt`Me`}
            detail={gt`Includes threads you watch`}
            selected={draft.users.includes("me")}
            onPress={() => toggleUser("me")}
          />
          <Option
            label={gt`Everyone`}
            selected={!draft.users.length}
            onPress={() => setDraft({ ...draft, users: [] })}
          />
          {choices.users.map((u) => (
            <Option
              key={u.key}
              label={u.label}
              detail={u.detail}
              selected={draft.users.includes(u.key)}
              onPress={() => toggleUser(u.key)}
            />
          ))}
        </Section>
        <Section title={gt`Environments`}>
          <Option
            label={gt`All environments`}
            selected={!draft.environments.length}
            onPress={() => setDraft({ ...draft, environments: [] })}
          />
          {choices.environments.map((e) => (
            <Option
              key={e.environmentId}
              label={e.label}
              selected={draft.environments.includes(e.environmentId)}
              onPress={() =>
                setDraft({
                  ...draft,
                  environments: toggleChoice(draft.environments, e.environmentId),
                })
              }
            />
          ))}
        </Section>
        <Section title={gt`Projects`}>
          <Option
            label={gt`All projects`}
            selected={!draft.projects.length}
            onPress={() => setDraft({ ...draft, projects: [] })}
          />
          {choices.projects.map((p) => (
            <Option
              key={p.key}
              label={p.label}
              detail={p.detail}
              selected={draft.projects.includes(p.key)}
              onPress={() => setDraft({ ...draft, projects: toggleChoice(draft.projects, p.key) })}
            />
          ))}
        </Section>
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
              autoFocus
              accessibilityLabel={gt`Workspace name`}
              placeholder={gt`Workspace name`}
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
  const selectTab = useSelectWorkspaceTab();
  const { list, index, update } = useThreadWorkspaces();
  const paddingTop = useContentTopInset();
  const choose = (filter: ThreadFilter) => {
    void update(applyFilter(list, filter));
    selectTab("threads");
  };
  return (
    <View className="flex-1 bg-screen" style={{ paddingTop }}>
      <ScreenScrollView contentContainerClassName="gap-5 px-4 pt-4 pb-32">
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
