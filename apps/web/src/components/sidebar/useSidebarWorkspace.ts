import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useEffect, useRef } from "react";
import { type SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import {
  workspaceThreads,
  defaultFilter,
  workspaceProjectScope,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { useChatWorkspaces } from "../../hooks/useChatWorkspaces";
import { threadWatches } from "../../state/threadWatches";
import { sharedEnvironmentsAtom, useInvitedEnvironments } from "../../state/multiplayer";
import { sidebarBotsThreadKey as threadShellKey } from "../../sidebarBots";
import type { RefObject } from "react";

const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];

export function useSidebarWorkspace() {
  const workspaces = useChatWorkspaces();
  const workspace = workspaces.filter;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cache the latest workspace definitions for offline use
  useEffect(workspaces.sync, [workspaces.sync]);
  const hiddenIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const excludedIds = workspace ? [] : hiddenIds;
  const quickProjectKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const persistedProjectScopeKeys = workspace ? [] : quickProjectKeys;

  return { workspaces, workspace, excludedIds, persistedProjectScopeKeys };
}

export function useWorkspaceThreads(
  shells: readonly EnvironmentThreadShell[],
  workspace: ReturnType<typeof useChatWorkspaces>["filter"],
  botThreadKeys: ReadonlySet<string>,
) {
  const invited = useInvitedEnvironments();
  const shared = useAtomValue(sharedEnvironmentsAtom);
  const available = invited.size ? shells.filter((t) => !invited.has(t.environmentId)) : shells;
  const watches = useAtomValue(threadWatches.rowsAtom);
  const allThreads = workspaceThreads(workspace ?? defaultFilter, available, shared, watches);
  const globalBots = botThreadKeys.size
    ? workspaceThreads(
        defaultFilter,
        available.filter((t) => botThreadKeys.has(threadShellKey(t))),
        shared,
        watches.filter((w) => botThreadKeys.has(threadShellKey(w.thread))),
      )
    : EMPTY_THREADS;

  return { allThreads, globalBots };
}

export function useWorkspaceScope(
  workspaces: ReturnType<typeof useChatWorkspaces>,
  projectScopeKeys: readonly string[],
  excludedIds: readonly string[],
  scopeGroups: readonly SidebarProjectSnapshot[],
  scopedProjectKeys: ReadonlySet<string> | null,
  projects: Parameters<typeof workspaceProjectScope>[1],
  clearSelection: () => void,
  sidebarContentRef: RefObject<HTMLElement | null>,
) {
  const workspace = workspaces.filter;
  const workspaceScope = workspace ? workspaceProjectScope(workspace, projects) : null;
  const projectScopeKey = JSON.stringify([
    projectScopeKeys,
    excludedIds,
    workspaces.list.activeServerKey,
    workspace,
  ]);
  const draftKeys = workspaceScope ? workspaceScope.draftKeys : scopedProjectKeys;
  const workspaceGroups = workspaceScope?.keys
    ? scopeGroups.filter((group) =>
        group.memberProjectRefs.some((ref) =>
          workspaceScope.keys?.has(ref.environmentId + ":" + ref.projectId),
        ),
      )
    : null;

  const activeScope = workspace ? projectScopeKey : null;
  const previousScope = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- server edits and palette switches can hide selected rows
  useEffect(() => {
    if (previousScope.current === activeScope) return;
    previousScope.current = activeScope;
    clearSelection();
    sidebarContentRef.current?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
  }, [activeScope, clearSelection, previousScope, sidebarContentRef]);

  return { workspaceScope, projectScopeKey, draftKeys, workspaceGroups };
}
