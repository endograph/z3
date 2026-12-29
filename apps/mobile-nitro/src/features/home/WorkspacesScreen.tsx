import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { useAtomValue } from "@effect/atom-react";
import {
  activeFilter,
  applyFilter,
  defaultFilter,
  filterChoices,
  removeWorkspace,
  workspaceSaveState,
  workspaceMenus,
  pageWorkspace,
  workspaceIndex,
  type ThreadFilter,
} from "@t3tools/client-runtime/state/thread-workspaces";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useRef, type ReactNode, useMemo, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import {
  AnimationCurve,
  type ViewRef,
  View,
  Text,
  GestureRecognizerState,
  PanGestureRecognizer,
} from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { useLayoutEffect } from "react";
import { useIsFocused } from "../../lib/screenState.ts";
import { openWorkspaces, openAppLink } from "../../navigation/rootNavigation.ts";
import { multiplayerEnvironment, invitations } from "../../state/multiplayer.ts";
import { ownEnvironmentsAtom } from "../../state/threadList.ts";
import { environmentProjects } from "../../state/threads.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { GroupedSection, GroupedRow } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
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
const check = (selected: boolean) => (selected ? "checkmark.circle.fill" : "circle");
export function WorkspacePager({ children }: { children: ReactNode }) {
  const page = useRef<ViewRef | null>(null);
  const m = useMessages();
  const theme = useTheme();
  const list = useAtomValue(preferencesAtom).threadListFilters;
  const index = workspaceIndex(list);
  const gestures = useMemo(() => {
    const pan = new PanGestureRecognizer();
    pan.onPan = (g, view) => {
      const node = page.current;
      if (!node || !list.saved?.length) return;
      const { x, y } = g.translation(view);
      const width = node.getFrame().width;
      if (g.state === GestureRecognizerState.Changed) {
        node.setTranslation(
          Math.abs(x) > Math.abs(y) ? Math.min(width, Math.max(-width, x)) : 0,
          0,
          0,
        );
        return;
      }
      if (g.state === GestureRecognizerState.Began) return;
      const next = g.state === GestureRecognizerState.Ended ? pageWorkspace(list, x, y) : list;
      if (next !== list) {
        node.setTranslation(-Math.sign(x) * width, 0, 0);
        void savePreferences({ threadListFilters: next });
      }
      node.animate(0.19, AnimationCurve.EaseOut, () => node.setTranslation(0, 0, 0));
    };
    return [pan];
  }, [list]);
  return (
    <View layout={{ flex: 1, overflow: "hidden" }}>
      <View ref={page} layout={{ flex: 1 }}>
        {list.saved?.length || index !== 0 ? (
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
              {index === 0
                ? m(msg("Default"))
                : (list.saved?.[index - 1]?.name ?? m(msg("Filters")))}
            </Text>
            {index >= 0 && list.saved?.length ? (
              <Text color={theme.muted} fontSize={13}>
                {index + 1 + "/" + (list.saved.length + 1)}
              </Text>
            ) : null}
          </View>
        ) : null}
        {children}
      </View>
    </View>
  );
}
export function WorkspacesTab() {
  const focused = useIsFocused();
  useLayoutEffect(() => {
    if (focused) openWorkspaces();
  }, [focused]);
  return null;
}
export function WorkspacesScreen() {
  const navigation = useNavigation();
  const m = useMessages();
  const list = useAtomValue(preferencesAtom).threadListFilters;
  const index = workspaceIndex(list);
  const choose = (filter: ThreadFilter) => {
    void savePreferences({ threadListFilters: applyFilter(list, filter) });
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
        <GroupedSection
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
    </>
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
  const menus = workspaceMenus(draft, choices, {
    me: m(msg("Me")),
    everyone: m(msg("Everyone")),
    allProjects: m(msg("All projects")),
    allEnvironments: m(msg("All environments")),
  });
  const { nameTaken, canSave, canApply, suggestion, resolvedName } = workspaceSaveState(
    list,
    draft,
    name,
    menus,
  );
  const rows = [
    [m(msg("Users")), menus.users],
    [m(msg("Environments")), menus.environments],
    [m(msg("Projects")), menus.projects],
  ] as const;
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
        <GroupedSection
          separated
          footer={draft.users.includes("me") ? m(msg("Includes threads you watch")) : ""}
        >
          {rows.map(([label, menu]) => (
            <ValueRow
              key={label}
              label={label}
              value={menu.value}
              chevron="down"
              menu={
                <MenuOverlay
                  accessibilityTitle={label}
                  items={menu.items.map((item) => ({ ...item, group: "" }))}
                  onSelect={(id) => setDraft((current) => menu.select(id, current))}
                />
              }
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
              threadListFilters: applyFilter(list, draft, resolvedName),
            });
            navigation.goBack();
          }}
        />
      </SettingsPage>
    </>
  );
}
