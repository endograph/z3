import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { part, plural, T, useGT } from "gt-react";
import {
  CheckIcon,
  FolderIcon,
  FolderPlusIcon,
  ChevronDownIcon,
  HouseIcon,
  LayersIcon,
  SlidersHorizontalIcon,
  SettingsIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useReducer,
  useRef,
  useState,
} from "react";

import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { shortcutLabelForCommand } from "~/keybindings";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { textDirection } from "~/textDirection";
import { SidebarEnvironmentFilter } from "./SidebarEnvironmentFilter";
import { ProjectRowActions } from "../ProjectComboboxRow";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { ADD_PROJECT_SCOPE_ITEM_VALUE, reduceSidebarProjectScopeMenuState } from "../Sidebar.logic";
import { useVirtualizedCombobox, VirtualizedComboboxList } from "../VirtualizedComboboxList";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { TooltipScrollDismissArea } from "../ui/tooltip";
import {
  workspaceLabel,
  workspaceIndex,
  type ThreadListFilters,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { WorkspaceFilters } from "./WorkspaceFilters";
import type { useChatWorkspaces } from "../../hooks/useChatWorkspaces";

const HOME = "workspace:home";
const CUSTOM = "workspace:custom";

const ALL_PROJECTS_SCOPE_VALUE = "all";

const EMPTY_PROJECT_GROUP_MAP: ReadonlyMap<string, SidebarProjectSnapshot> = new Map();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function identityKey(value: string) {
  return value;
}

function ProjectScopeRowIcon(props: {
  readonly isSelected: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

export interface SidebarProjectScopeMenuProps {
  readonly workspaces: ReturnType<typeof useChatWorkspaces>;
  readonly draftList: ThreadListFilters;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly environments: readonly { environmentId: EnvironmentId; label: string }[];
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly onChangeEnvironmentFilter: (next: ReadonlySet<EnvironmentId>) => void;
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly scopedProjectGroups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly onOpenProjectSettings: (projectGroup: SidebarProjectSnapshot) => void;
  readonly onOpenAddProject: () => void;
}

/**
 * Isolated sidebar project scope dropdown. Keeps transient open/search state and virtualized
 * list work out of `Sidebar` so opening or filtering never re-renders thread rows.
 */
export function SidebarProjectScopeMenu({
  workspaces,
  draftList,
  triggerRef,
  environments,
  excludedEnvironmentIds,
  onChangeEnvironmentFilter,
  scopeGroups,
  scopedProjectGroups,
  projectScopeKeys,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  keybindings,
  onSetProjectScopeKeys,
  onToggleProjectScopeKey,
  onOpenProjectSettings,
  onOpenAddProject,
}: SidebarProjectScopeMenuProps) {
  const gt = useGT();
  const selected = environments.filter(
    (environment) => !excludedEnvironmentIds.has(environment.environmentId),
  );
  const filtered = selected.length < environments.length;
  const showEnvironmentFilter = environments.length > 1 || filtered;
  const environmentLabel = !filtered
    ? gt`All environments`
    : selected.length === 0
      ? gt`No environments`
      : selected.length === 1
        ? selected[0]!.label
        : gt`${plural(
            { count: selected.length },
            {
              one: part`${{ count: selected.length }} environments`,
              other: part`${{ count: selected.length }} environments`,
            },
          )}`;

  const [editing, setEditing] = useState(false);
  const quick = filtered || scopedProjectGroups.length > 0;
  const current = quick ? -1 : workspaceIndex(workspaces.list);
  const saved = new Map(
    (workspaces.list.saved ?? []).map((w) => ["workspace:" + w.serverKey, w] as const),
  );
  const title = quick
    ? gt`Custom`
    : workspaceLabel(workspaces.list, { home: gt`Home`, custom: gt`Custom` });
  const selectedWorkspace =
    current === 0 ? HOME : current < 0 ? CUSTOM : "workspace:" + workspaces.list.activeServerKey;
  const [menuState, dispatchMenu] = useReducer(reduceSidebarProjectScopeMenuState, {
    open: false,
    query: "",
  });
  const [popupMounted, setPopupMounted] = useState(false);
  const hasPopupContent = menuState.open || popupMounted;
  const baseFilter = ComboboxPrimitive.useFilter();
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const combobox = useVirtualizedCombobox();
  // Safari may click after Ctrl+click opens settings; suppress that selection until the picker reopens.
  const suppressNextScopeChangeRef = useRef(false);

  const baseKeys: readonly string[] = [
    HOME,
    ...saved.keys(),
    CUSTOM,
    ADD_PROJECT_SCOPE_ITEM_VALUE,
    ...(scopedProjectGroups.length ? [ALL_PROJECTS_SCOPE_VALUE] : []),
    ...scopeGroups.map((project) => project.projectKey),
  ];
  const projectGroupByScopeKey: ReadonlyMap<string, SidebarProjectSnapshot> = hasPopupContent
    ? new Map(scopeGroups.map((project) => [project.projectKey, project] as const))
    : EMPTY_PROJECT_GROUP_MAP;

  // Pinning from a row keeps rows in place while the menu is open.
  const orderedKeys = useOrderWhileOpen(baseKeys, identityKey, hasPopupContent);

  const projectScopeKeySet: ReadonlySet<string> = hasPopupContent
    ? new Set(projectScopeKeys)
    : EMPTY_STRING_SET;

  const selectedKey =
    projectScopeKeys.length === 1
      ? projectScopeKeys[0]
      : selectedWorkspace === CUSTOM
        ? null
        : selectedWorkspace;
  const initialSelectedIndex =
    hasPopupContent && projectScopeKeys.length > 0 ? orderedKeys.indexOf(projectScopeKeys[0]!) : -1;

  const normalizedQuery = hasPopupContent ? menuState.query.trim().normalize("NFC") : "";
  const filteredKeys: readonly string[] =
    !hasPopupContent || normalizedQuery.length === 0
      ? orderedKeys
      : orderedKeys.filter((key) => {
          if (key === ALL_PROJECTS_SCOPE_VALUE || key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
            return false;
          }
          if (key === HOME || key === CUSTOM || saved.has(key))
            return baseFilter.contains(labelForKey(key), normalizedQuery);
          const project = projectGroupByScopeKey.get(key);
          return (
            project !== undefined &&
            baseFilter.contains(project.displayName.normalize("NFC"), normalizedQuery)
          );
        });

  function labelForKey(key: string): string {
    if (key === HOME) return gt`Home`;
    if (key === CUSTOM) return gt`Custom filters`;
    const workspace = saved.get(key);
    if (workspace) return workspace.name;
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) return gt`Add project`;
    if (key === ALL_PROJECTS_SCOPE_VALUE) return gt`All projects`;
    return projectGroupByScopeKey.get(key)?.displayName ?? key;
  }

  const shortcut = shortcutLabelForCommand(keybindings, "sidebar.workspaces");
  const pinShortcutLabel = hasPopupContent
    ? shortcutLabelForCommand(keybindings, "thread.pin")
    : null;

  const handleProjectSettings = (
    event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
    projectGroup: SidebarProjectSnapshot,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    suppressNextScopeChangeRef.current = true;
    combobox.clearHighlight();
    dispatchMenu({ type: "project-settings-opened" });
    onOpenProjectSettings(projectGroup);
  };

  const commitKeySelection = (key: string) => {
    if (key === HOME || saved.has(key)) {
      workspaces.switchTo(saved.get(key));
      return;
    }
    if (key === CUSTOM) {
      setEditing(true);
      return;
    }
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
      dispatchMenu({ type: "open-changed", open: false });
      onOpenAddProject();
      return;
    }
    if (key === ALL_PROJECTS_SCOPE_VALUE) {
      onSetProjectScopeKeys([]);
    } else {
      onSetProjectScopeKeys([key]);
    }
  };

  const listExtraData = {
    projectScopeKeys,
    showProjectEnvironments,
    primaryEnvironmentId,
    environmentMachineById,
    pinShortcutLabel,
    saved,
    selectedWorkspace,
    scopeGroups,
  };

  return (
    <>
      {editing ? (
        <WorkspaceFilters
          list={draftList}
          onClose={() => setEditing(false)}
          onApply={workspaces.select}
        />
      ) : null}
      <Combobox
        items={orderedKeys}
        filteredItems={filteredKeys}
        autoHighlight
        virtualized
        itemToStringLabel={labelForKey}
        open={menuState.open}
        onOpenChange={(open, eventDetails) => {
          if (eventDetails.isCanceled) return;
          if (open) {
            suppressNextScopeChangeRef.current = false;
            setPopupMounted(true);
          }
          if (!open) combobox.clearHighlight();
          dispatchMenu({ type: "open-changed", open });
        }}
        onOpenChangeComplete={(open) => {
          if (!open) setPopupMounted(false);
        }}
        onItemHighlighted={(key, eventDetails) => {
          combobox.onItemHighlighted(menuState.open, key, eventDetails);
        }}
        value={selectedKey}
        onValueChange={(key, eventDetails) => {
          if (suppressNextScopeChangeRef.current) {
            suppressNextScopeChangeRef.current = false;
            return;
          }
          if (!key) return;
          if (
            projectGroupByScopeKey.has(key) &&
            key !== ALL_PROJECTS_SCOPE_VALUE &&
            eventDetails.event instanceof MouseEvent &&
            eventDetails.event.shiftKey
          ) {
            // Canceling skips Base UI's commit, which would freeze the search query, and its close.
            eventDetails.cancel();
            onToggleProjectScopeKey(key);
            return;
          }
          commitKeySelection(key);
        }}
      >
        <ComboboxTrigger
          ref={triggerRef}
          aria-label={gt`Workspaces`}
          title={shortcut ? title + " · " + shortcut : title}
          render={<Button variant="ghost" size="sm" className="max-w-full" />}
        >
          <span dir="auto" className="truncate font-semibold">
            {title}
          </span>
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </ComboboxTrigger>
        {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
        <ComboboxPopup
          maxHeight={showEnvironmentFilter ? "available" : "default"}
          aria-label={gt`Workspaces`}
          align="start"
          collisionAvoidance={{ side: "flip", align: "shift" }}
          className="w-[min(18rem,var(--available-width))] overflow-hidden"
          finalFocus={(closeType) => closeType === "keyboard"}
          render={<TooltipScrollDismissArea holdPositionOnExit />}
        >
          <ComboboxSearchInput
            aria-label={gt`Search workspaces and projects`}
            placeholder={gt`Search workspaces and projects`}
            value={menuState.query}
            onKeyDown={(event) => {
              if (
                event.defaultPrevented ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              ) {
                return;
              }
              const scopeKey = combobox.getHighlightedKey();
              const project = scopeKey ? projectGroupByScopeKey.get(scopeKey) : null;
              // The thread pin shortcut pins the highlighted project here.
              if (
                project &&
                canPinProjectGroup(project) &&
                isProjectPinShortcut(event, keybindings)
              ) {
                event.preventDefault();
                event.stopPropagation();
                toggleProjectGroupPin(project);
                return;
              }
              if (event.ctrlKey || event.altKey || event.metaKey) return;
              if (event.shiftKey && event.key === "Enter") {
                if (!project) return;
                event.preventDefault();
                onToggleProjectScopeKey(project.projectKey);
                return;
              }
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
                return;
              }
              if (project) handleProjectSettings(event, project);
            }}
            onChange={(event) => {
              dispatchMenu({
                type: "query-changed",
                query: event.target.value,
              });
            }}
          />
          <ComboboxEmpty>
            <T>No results.</T>
          </ComboboxEmpty>
          <VirtualizedComboboxList
            items={filteredKeys}
            controller={combobox}
            extraData={listExtraData}
            initialSelectedIndex={initialSelectedIndex}
            searchQuery={menuState.query}
            aria-multiselectable
            aria-label={gt`Workspaces`}
            renderItem={(key, index) => {
              const label = labelForKey(key);
              const workspace = saved.get(key);
              if (key === HOME || key === CUSTOM || workspace) {
                const Icon =
                  key === HOME ? HouseIcon : key === CUSTOM ? SlidersHorizontalIcon : LayersIcon;
                return (
                  <ComboboxItem
                    key={key}
                    index={index}
                    aria-posinset={index + 1}
                    aria-setsize={filteredKeys.length}
                    hideIndicator
                    value={key}
                    aria-selected={key === selectedWorkspace && !quick}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="min-w-0 truncate text-sm" dir="auto">
                      {label}
                    </span>
                    <span className="ml-auto flex h-7 min-w-0 items-center gap-2 sm:h-6">
                      {workspace && environments.length > 1 ? (
                        <span dir="auto" className="truncate text-xs text-muted-foreground">
                          {workspace.serverLabel}
                        </span>
                      ) : null}
                      {key === selectedWorkspace && !quick ? (
                        <CheckIcon className="size-4 shrink-0" />
                      ) : null}
                    </span>
                  </ComboboxItem>
                );
              }
              if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
                return (
                  <ComboboxItem
                    key={key}
                    index={index}
                    aria-posinset={index + 1}
                    aria-setsize={filteredKeys.length}
                    hideIndicator
                    value={key}
                  >
                    <FolderPlusIcon className="size-4 shrink-0" />
                    <span dir="auto" className="min-w-0 truncate text-sm">
                      {label}
                    </span>
                    {/* Keeps "Add project" as tall as the project rows. */}
                    <span className="ml-auto size-7 shrink-0 sm:size-6" />
                  </ComboboxItem>
                );
              }
              const project = projectGroupByScopeKey.get(key) ?? null;
              const isSelected = project
                ? projectScopeKeySet.has(key)
                : projectScopeKeys.length === 0;
              return (
                <ComboboxItem
                  key={key}
                  index={index}
                  aria-posinset={index + 1}
                  aria-setsize={filteredKeys.length}
                  hideIndicator
                  value={key}
                  aria-selected={isSelected}
                  // The icon badge marks selection; Base UI's single value would shade one row.
                  data-selected={undefined}
                  onContextMenu={(event) => {
                    if (project) handleProjectSettings(event, project);
                  }}
                >
                  <ProjectScopeRowIcon isSelected={isSelected}>
                    {project ? (
                      <ProjectFavicon
                        project={project}
                        fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                        className="size-4 shrink-0"
                        defer
                      />
                    ) : (
                      <FolderIcon className="size-4 shrink-0" />
                    )}
                  </ProjectScopeRowIcon>
                  <span
                    className="min-w-0 truncate text-sm"
                    dir={project ? textDirection(label) : undefined}
                  >
                    {label}
                  </span>
                  {project && showProjectEnvironments ? (
                    <ProjectEnvironmentBadge
                      group={project}
                      primaryEnvironmentId={primaryEnvironmentId}
                      machineByEnvironmentId={environmentMachineById}
                    />
                  ) : null}
                  {project ? (
                    <ProjectRowActions
                      pin={
                        canPinProjectGroup(project) ? (
                          <ProjectPinButton
                            name={project.displayName}
                            pinned={project.pinned}
                            shortcutLabel={pinShortcutLabel}
                            onToggle={() => toggleProjectGroupPin(project)}
                          />
                        ) : null
                      }
                      settings={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          tabIndex={-1}
                          aria-hidden="true"
                          title={gt`Project settings for ${{ project: project.displayName }}`}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            handleProjectSettings(event, project);
                          }}
                        >
                          <SettingsIcon className="size-3.5" />
                        </Button>
                      }
                    />
                  ) : (
                    // Keeps "All projects" as tall as the project rows.
                    <span className="ml-auto size-7 shrink-0 sm:size-6" />
                  )}
                </ComboboxItem>
              );
            }}
          />
          {showEnvironmentFilter ? (
            <SidebarEnvironmentFilter
              label={environmentLabel}
              selectedCount={selected.length}
              environments={environments}
              excludedEnvironmentIds={excludedEnvironmentIds}
              machineByEnvironmentId={environmentMachineById}
              primaryEnvironmentId={primaryEnvironmentId}
              onChange={onChangeEnvironmentFilter}
            />
          ) : null}
        </ComboboxPopup>
      </Combobox>
    </>
  );
}
