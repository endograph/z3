import { useAtomValue } from "@effect/atom-react";
import {
  activeFilter,
  applyFilter,
  defaultFilter,
  filterChoices,
  removeWorkspace,
  workspaceSaveState,
  toggleChoice,
  pageWorkspace,
  workspaceIndex,
  type ThreadFilter,
} from "@t3tools/client-runtime/state/thread-workspaces";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { View, Text, GestureRecognizerState, PanGestureRecognizer } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { multiplayerEnvironment, invitations } from "../../state/multiplayer.ts";
import { ownEnvironmentsAtom } from "../../state/threadList.ts";
import { environmentProjects } from "../../state/threads.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { GroupedSection, GroupedRow } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { FieldRow, SettingsPage, Note } from "../settings/controls.tsx";

export const sharedPeople = Atom.make(
  (get) =>
    new Map(
      get(invitations.ownEnvironmentIdsAtom).flatMap((id) => {
        const state = get(multiplayerEnvironment.stateAtom(id));
        return state ? [[id, state] as const] : [];
      }),
    ),
);
const check = (selected: boolean) => (selected ? "checkmark.circle.fill" : "circle");
export function WorkspaceTitle() {
  const m = useMessages();
  const theme = useTheme();
  const list = useAtomValue(preferencesAtom).threadListFilters;
  const index = workspaceIndex(list);
  const gestures = useMemo(() => {
    const pan = new PanGestureRecognizer();
    pan.onPan = (g, view) => {
      if (g.state !== GestureRecognizerState.Ended) return;
      const { x, y } = g.translation(view);
      const next = pageWorkspace(list, x, y);
      if (next !== list) void savePreferences({ threadListFilters: next });
    };
    return [pan];
  }, [list]);
  if (!list.saved?.length && index === 0) return null;
  return (
    <View
      gestureRecognizers={gestures}
      layout={{
        paddingHorizontal: 20,
        height: 44,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
      }}
    >
      <Text numberOfLines={1} fontWeight="bold" fontSize={18} color={theme.foreground}>
        {index === 0 ? m(msg("Default")) : (list.saved?.[index - 1]?.name ?? m(msg("Filters")))}
      </Text>
      {index >= 0 && list.saved?.length ? (
        <Text color={theme.muted} fontSize={13}>
          {index + 1 + "/" + (list.saved.length + 1)}
        </Text>
      ) : null}
    </View>
  );
}
export function WorkspacesScreen() {
  const m = useMessages();
  const list = useAtomValue(preferencesAtom).threadListFilters;
  const index = workspaceIndex(list);
  const choose = (filter: ThreadFilter) => {
    void savePreferences({ threadListFilters: applyFilter(list, filter) });
    openAppLink({ kind: "chats" });
  };
  return (
    <SettingsPage>
      <GroupedSection
        title={m(msg("Workspaces"))}
        footer={m(msg("Save filters from Chats, then swipe the title to switch workspaces."))}
      >
        <GroupedRow
          title={m(msg("Default"))}
          subtitle={m(msg("Me · All projects · All environments"))}
          icon={check(index === 0)}
          onPress={() => choose(defaultFilter)}
        />
        {list.saved?.map(({ name, filter }, i) => (
          <GroupedRow
            key={name}
            title={name}
            icon={check(index === i + 1)}
            onPress={() => choose(filter)}
            accessory={
              <Button
                compact
                tone="text"
                label={m(msg("Delete"))}
                onPress={() =>
                  void savePreferences({ threadListFilters: removeWorkspace(list, i) })
                }
              />
            }
          />
        ))}
      </GroupedSection>
    </SettingsPage>
  );
}
export function ThreadFiltersScreen() {
  const m = useMessages();
  const navigation = useNavigation();
  const list = useAtomValue(preferencesAtom).threadListFilters;
  const [draft, setDraft] = useState(activeFilter(list));
  const [name, setName] = useState<string | null>(null);
  const environments = useAtomValue(ownEnvironmentsAtom)
    .filter((e) => e.isEnabled)
    .map((e) => ({ environmentId: e.environmentId, label: e.environmentLabel }));
  const choices = filterChoices(
    environments,
    useAtomValue(environmentProjects.projectsAtom),
    useAtomValue(sharedPeople),
  );
  const { nameTaken, canSave, canApply } = workspaceSaveState(list, draft, name);
  const toggleUser = (key: string) => setDraft({ ...draft, users: toggleChoice(draft.users, key) });
  return (
    <>
      <NavigationBar
        title={{ text: m(msg("Filter threads")) }}
        actions={{
          items: [
            { id: "close", title: m(msg("Close")), systemImage: "xmark" },
            { id: "reset", title: m(msg("Reset")), systemImage: "arrow.clockwise" },
          ],
          onSelect: (id) => {
            if (id === "close") navigation.goBack();
            else {
              setDraft(defaultFilter);
              setName(null);
            }
          },
        }}
      />
      <SettingsPage>
        <GroupedSection title={m(msg("Users"))}>
          <GroupedRow
            icon={check(draft.users.includes("me"))}
            title={m(msg("Me"))}
            subtitle={m(msg("Includes threads you watch"))}
            onPress={() => toggleUser("me")}
          />
          <GroupedRow
            icon={check(!draft.users.length)}
            title={m(msg("Everyone"))}
            onPress={() => setDraft({ ...draft, users: [] })}
          />
          {choices.users.map((u) => (
            <GroupedRow
              key={u.key}
              title={u.label}
              subtitle={u.detail}
              icon={check(draft.users.includes(u.key))}
              onPress={() => toggleUser(u.key)}
            />
          ))}
        </GroupedSection>
        <GroupedSection title={m(msg("Environments"))}>
          <GroupedRow
            icon={check(!draft.environments.length)}
            title={m(msg("All environments"))}
            onPress={() => setDraft({ ...draft, environments: [] })}
          />
          {choices.environments.map((e) => (
            <GroupedRow
              key={e.environmentId}
              title={e.label}
              icon={check(draft.environments.includes(e.environmentId))}
              onPress={() =>
                setDraft({
                  ...draft,
                  environments: toggleChoice(draft.environments, e.environmentId),
                })
              }
            />
          ))}
        </GroupedSection>
        <GroupedSection title={m(msg("Projects"))}>
          <GroupedRow
            icon={check(!draft.projects.length)}
            title={m(msg("All projects"))}
            onPress={() => setDraft({ ...draft, projects: [] })}
          />
          {choices.projects.map((p) => (
            <GroupedRow
              key={p.key}
              title={p.label}
              subtitle={p.detail ?? ""}
              icon={check(draft.projects.includes(p.key))}
              onPress={() => setDraft({ ...draft, projects: toggleChoice(draft.projects, p.key) })}
            />
          ))}
        </GroupedSection>
        {name === null ? (
          <Button
            label={m(msg("Save as workspace"))}
            tone="text"
            disabled={!canSave}
            onPress={() => setName("")}
          />
        ) : (
          <GroupedSection>
            <FieldRow
              defaultValue=""
              autoFocus
              placeholder={m(msg("Workspace name"))}
              onRemove={() => setName(null)}
              onChange={setName}
            />
          </GroupedSection>
        )}
        {nameTaken ? <Note tone="danger">{m(msg("Name already in use"))}</Note> : null}
        <Button
          fullWidth
          label={m(msg("Apply"))}
          tone="primary"
          disabled={!canApply}
          onPress={() => {
            void savePreferences({
              threadListFilters: applyFilter(list, draft, name ?? undefined),
            });
            navigation.goBack();
          }}
        />
      </SettingsPage>
    </>
  );
}
