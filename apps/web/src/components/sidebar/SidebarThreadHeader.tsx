import { useGT } from "gt-react";
import { SearchIcon, SlidersHorizontalIcon, SquarePenIcon, XIcon } from "lucide-react";
import {
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";

import type { ThreadListFilters } from "@t3tools/client-runtime/state/thread-workspaces";
import { WorkspaceFilters } from "./WorkspaceFilters";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { textDirection } from "~/textDirection";
import {
  activeSearchResultIndex,
  searchResultElementId,
  type SearchHighlight,
} from "./SidebarSearchResults";

export interface SidebarThreadHeaderProps {
  projectScope: ReactNode;
  draftList: ThreadListFilters;
  onApplyFilters: (list: ThreadListFilters) => void;
  searchOpen: boolean;
  onCloseSearch: () => void;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchFocus: () => void;
  onSearchClick: () => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultKeys: ReadonlyArray<string>;
  searchHighlight: SearchHighlight;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  projectScope,
  draftList,
  onApplyFilters,
  searchOpen,
  onCloseSearch,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchFocus,
  onSearchClick,
  onSearchKeyDown,
  isSearching,
  searchResultKeys,
  searchHighlight,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const newThreadLabel = newThreadShortcutLabel
    ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New thread`;

  return (
    <>
      {editing ? (
        <WorkspaceFilters
          list={draftList}
          onClose={() => setEditing(false)}
          onApply={onApplyFilters}
        />
      ) : null}
      <div className="isolate flex h-8 items-center gap-1">
        <div className={searchOpen ? "shrink-0" : "flex min-w-0 flex-1 items-center"}>
          {projectScope}
        </div>
        {searchOpen ? (
          <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
            <SidebarSearchInput
              inputRef={searchInputRef}
              query={searchQuery}
              onQueryChange={onSearchQueryChange}
              onFocus={onSearchFocus}
              onClick={onSearchClick}
              onKeyDown={onSearchKeyDown}
              isSearching={isSearching}
              resultKeys={searchResultKeys}
              highlight={searchHighlight}
            />
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              className="shrink-0"
              aria-label={isSearching ? gt`Clear thread search` : gt`Close`}
              onClick={() => {
                if (!isSearching) {
                  onCloseSearch();
                  return;
                }
                onClearSearch();
                searchInputRef.current?.focus();
              }}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        ) : null}
        <div className="flex shrink-0 items-center">
          {!searchOpen ? (
            <SidebarHeaderIconButton
              label={gt`Search threads`}
              onClick={() => {
                onSearchFocus();
                onSearchClick();
              }}
            >
              <SearchIcon />
            </SidebarHeaderIconButton>
          ) : null}
          <SidebarHeaderIconButton label={gt`Custom filters`} onClick={() => setEditing(true)}>
            <SlidersHorizontalIcon />
          </SidebarHeaderIconButton>
          <SidebarHeaderIconButton
            label={gt`New thread`}
            tooltip={
              showNewThreadInProjectHint ? (
                <span className="flex flex-col gap-0.5">
                  <span>{newThreadLabel}</span>
                  <span className="text-muted-foreground">
                    {newThreadInProjectShortcutLabel
                      ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                      : gt`New thread in current project: Shift+click`}
                  </span>
                </span>
              ) : (
                newThreadLabel
              )
            }
            disabled={newThreadDisabled}
            onClick={onNewThread}
          >
            <SquarePenIcon />
          </SidebarHeaderIconButton>
        </div>
      </div>
    </>
  );
}

/** The part of the header that follows the highlighted result. */
function SidebarSearchInput({
  inputRef,
  ...props
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onFocus: () => void;
  onClick: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  resultKeys: ReadonlyArray<string>;
  highlight: SearchHighlight;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.resultKeys, key, !props.isSearching),
  );
  const resultsVisible = props.resultKeys.length > 0;
  return (
    // Native search inputs clear on Escape even during IME composition.
    <SidebarInput
      ref={inputRef}
      autoFocus
      nativeInput
      type="text"
      enterKeyHint="search"
      dir={textDirection(props.query) ?? "auto"}
      value={props.query}
      onChange={(event) => props.onQueryChange(event.currentTarget.value)}
      onFocus={props.onFocus}
      onClick={props.onClick}
      onKeyDown={props.onKeyDown}
      placeholder={gt({ context: "search field placeholder" })`Search`}
      aria-label={gt`Search threads`}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={resultsVisible}
      aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
      aria-activedescendant={
        resultsVisible && activeIndex >= 0 ? searchResultElementId(activeIndex) : undefined
      }
      className="min-w-0 flex-1"
    />
  );
}

function SidebarHeaderIconButton({
  label,
  tooltip = label,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className="relative size-7 shrink-0 not-pointer-fine:w-9 not-pointer-fine:overflow-visible"
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 h-12 w-full -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
