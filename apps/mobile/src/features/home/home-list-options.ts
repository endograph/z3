import { MotionProvider, Preview } from "./workspace-motion";
import { useAtomValue } from "@effect/atom-react";
import {
  activeFilter,
  emptyList,
  workspaceIndex,
  type ThreadListFilters,
} from "@t3tools/client-runtime/state/thread-workspaces";
import {
  type SidebarProjectGroupingMode,
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
} from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { createContext, createElement, useContext, type PropsWithChildren } from "react";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

const Grouping = createContext<SidebarProjectGroupingMode>("repository");
export function HomeListOptionsProvider({
  children,
  projectGroupingMode,
}: PropsWithChildren<{ readonly projectGroupingMode: SidebarProjectGroupingMode }>) {
  return createElement(
    Grouping,
    { value: projectGroupingMode },
    createElement(MotionProvider, null, children),
  );
}
export function useThreadWorkspaces() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const list =
    useContext(Preview) ??
    (AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadListFilters ?? emptyList)
      : emptyList);
  const save = useAtomCommand(saveMobilePreferences);
  return {
    list,
    filter: activeFilter(list),
    index: workspaceIndex(list),
    update: (next: ThreadListFilters) => save({ threadListFilters: next }),
  };
}
export function useHomeListOptions() {
  const { list } = useThreadWorkspaces();
  return {
    options: {
      selectedEnvironmentId: list.environmentId,
      selectedProjectKey: list.projectKey,
      projectSortOrder:
        DEFAULT_SIDEBAR_PROJECT_SORT_ORDER === "manual"
          ? ("updated_at" as const)
          : DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
      projectGroupingMode: useContext(Grouping),
    },
  };
}
