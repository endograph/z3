import {
  applyFilter,
  commonsFilter,
  emptyList,
  ThreadListFilters,
} from "@t3tools/client-runtime/state/thread-workspaces";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { writeLocalStorageValue } from "./hooks/useLocalStorage";
import { useUiStateStore } from "./uiStateStore";

export const chatWorkspaceKey = "t3code:chat-workspaces:v1";

export function clearQuickFilters() {
  useUiStateStore.setState({ sidebarExcludedEnvironmentIds: [], sidebarProjectScopeKeys: [] });
}

export function openCommonsWorkspace(environmentId: EnvironmentId) {
  clearQuickFilters();
  writeLocalStorageValue(
    chatWorkspaceKey,
    applyFilter(emptyList, commonsFilter(environmentId)),
    emptyList,
    ThreadListFilters,
  );
}
