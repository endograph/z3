import * as Equal from "effect/Equal";
import { useAtomValue } from "@effect/atom-react";
import {
  ThreadListFilters,
  activeFilter,
  applyFilter,
  defaultFilter,
  emptyList,
  syncChatWorkspaces,
  workspaceIndex,
  workspaceOptions,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { environmentPresentations } from "../state/presentation";
import { useInvitedEnvironments } from "../state/multiplayer";
import { environmentCatalog } from "../connection/catalog";
import { environmentServerConfigsAtom } from "../state/server";
import { chatWorkspaceKey, clearQuickFilters } from "../chatWorkspaceStorage";
import { useLocalStorage, readLocalStorageValue } from "./useLocalStorage";

export function readChatWorkspace() {
  const list = readLocalStorageValue(chatWorkspaceKey, emptyList, ThreadListFilters);
  return workspaceIndex(list) === 0 ? null : activeFilter(list);
}

export function useChatWorkspaces() {
  const [stored, write] = useLocalStorage(chatWorkspaceKey, emptyList, ThreadListFilters);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const list = syncChatWorkspaces(stored, configs, catalog);
  const picker = workspaceOptions(
    list,
    useAtomValue(environmentPresentations.presentationsAtom),
    useInvitedEnvironments(),
  );
  const { index } = picker;
  const save = (next: ThreadListFilters) => {
    const selected = next.saved?.find((w) => w.serverKey === next.activeServerKey);
    const snapshot = { ...next, saved: selected ? [selected] : [] };
    if (!Equal.equals(stored, snapshot)) write(snapshot);
  };
  const select = (next: ThreadListFilters) => {
    clearQuickFilters();
    save(next);
  };
  return {
    list,
    ...picker,
    filter: index === 0 ? null : activeFilter(list),
    sync: () => {
      if (stored.activeServerKey && stored !== list) save(list);
    },
    clear: () => {
      if (index !== 0) save(applyFilter(list, defaultFilter));
    },
    select,
    switchTo: (workspace?: NonNullable<ThreadListFilters["saved"]>[number]) =>
      select(
        applyFilter(list, workspace?.filter ?? defaultFilter, undefined, workspace?.serverKey),
      ),
  };
}
