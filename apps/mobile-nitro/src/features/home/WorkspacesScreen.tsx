import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { useAtomValue } from "@effect/atom-react";
import {
  activeFilter,
  applyFilter,
  defaultFilter,
  filterChoices,
  removeWorkspace,
  workspaceSaveState,
  editableGroups,
  addFilterGroup,
  type ThreadFilter,
} from "@t3tools/client-runtime/state/thread-workspaces";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { useMessages } from "../../i18n/messages.ts";
import { openWorkspaces, openAppLink } from "../../navigation/rootNavigation.ts";
import { multiplayerEnvironment, invitations } from "../../state/multiplayer.ts";
import { ownEnvironmentsAtom } from "../../state/threadList.ts";
import { environmentProjects } from "../../state/threads.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { GroupedSection, GroupedRow } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Button } from "../../ui/Button.tsx";
import { FieldRow, SettingsPage, Note, ValueRow } from "../settings/controls.tsx";

export const sharedPeople = Atom.make(
  (get) =>
    new Map(
      get(invitations.ownEnvironmentIdsAtom).flatMap((id) => {
        const state = get(multiplayerEnvironment.stateAtom(id));
        return state ? [[id, state] as const] : [];
      }),
    ),
);
export function WorkspacesScreen() {
  const navigation = useNavigation();
  const m = useMessages();
  const list = useAtomValue(preferencesAtom).threadListFilters;
  const choose = (filter: ThreadFilter, serverKey?: string) => {
    void savePreferences({ threadListFilters: applyFilter(list, filter, undefined, serverKey) });
    navigation.goBack();
    openAppLink({ kind: "chats" });
  };
  return (
    <>
      <NavigationBar
        title={{ text: m(msg("Workspaces")) }}
        actions={{
          items: [{ id: "close", title: m(msg("Close")), systemImage: "xmark" }],
          onSelect: () => navigation.goBack(),
        }}
      />
      <SettingsPage>
        <GroupedSection footer={m(msg("Save filters from Chats to add a workspace."))}>
          <GroupedRow
            title={m(msg("Home"))}
            subtitle={m(msg("Me · All projects · All environments"))}

            onPress={() => choose(defaultFilter)}
          />
          {list.saved?.map(({ name, filter, serverKey, serverLabel }, i) => (
            <GroupedRow
              key={serverKey ?? name}
              title={name}
              {...(serverLabel ? { subtitle: serverLabel } : {})}

              onPress={() => choose(filter, serverKey)}
              accessory={
                serverKey ? null : (
                  <Button
                    compact
                    tone="text"
                    label={m(msg("Delete"))}
                    onPress={() =>
                      void savePreferences({ threadListFilters: removeWorkspace(list, i) })
                    }
                  />
                )
              }
            />
          ))}
        </GroupedSection>
      </SettingsPage>
    </>
  );
}
export function ThreadFiltersScreen() {
  const m = useMessages();
  const navigation = useNavigation();
  const list = useAtomValue(preferencesAtom).threadListFilters;
  const [groups, setGroups] = useState(() => editableGroups(activeFilter(list)));
  const [name, setName] = useState<string | null>(null);
  const environments = useAtomValue(ownEnvironmentsAtom)
    .filter((e) => e.isEnabled)
    .map((e) => ({ environmentId: e.environmentId, label: e.environmentLabel }));
  const choices = filterChoices(
    environments,
    useAtomValue(environmentProjects.projectsAtom),
    useAtomValue(sharedPeople),
  );
  const labels = {
    me: m(msg("Me")),
    everyone: m(msg("Everyone")),
    allProjects: m(msg("All projects")),
    allEnvironments: m(msg("All environments")),
  };
  const {
    apply: applyDraft,
    sections,
    nameTaken,
    canSave,
    canApply,
    suggestion,
  } = workspaceSaveState(list, groups, name, choices, labels);
  const fields = [m(msg("Users")), m(msg("Environments")), m(msg("Projects"))] as const;
  return (
    <>
      <NavigationBar
        title={{ text: m(msg("Filter threads")) }}
        actions={{
          items: [
            { id: "close", title: m(msg("Close")), systemImage: "xmark" },
            { id: "workspaces", title: m(msg("Workspaces")), systemImage: "square.grid.2x2" },
            { id: "reset", title: m(msg("Reset")), systemImage: "arrow.clockwise" },
          ],
          onSelect: (id) => {
            if (id === "close") navigation.goBack();
            else if (id === "workspaces") openWorkspaces();
            else {
              setGroups(editableGroups());
              setName(null);
            }
          },
        }}
      />
      <SettingsPage>
        {sections.map(({ key, rows, includesMe, remove }, i) => (
          <GroupedSection
            key={key}
            separated
            {...(i > 0 ? { title: m(msg("OR")) } : {})}
            footer={includesMe ? m(msg("Includes threads you watch")) : ""}
          >
            {rows.map((menu, j) => (
              <ValueRow
                key={fields[j]!}
                label={fields[j]!}
                value={menu.value}
                chevron="down"
                menu={
                  <MenuOverlay
                    accessibilityTitle={fields[j]!}
                    items={menu.items.map((item) => ({ ...item, group: "" }))}
                    onSelect={(id) => setGroups(menu.select(id))}
                  />
                }
              />
            ))}
            {sections.length > 1 ? (
              <Button
                tone="text"
                compact
                label={m(msg("Remove group"))}
                onPress={() => setGroups(remove)}
              />
            ) : null}
          </GroupedSection>
        ))}
        <Button
          tone="text"
          icon="plus"
          label={m(msg("Add OR group"))}
          onPress={() => setGroups(addFilterGroup)}
        />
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
              label={m(msg("Workspace name"))}
              placeholder={suggestion}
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
              threadListFilters: applyDraft(),
            });
            navigation.goBack();
          }}
        />
      </SettingsPage>
    </>
  );
}
