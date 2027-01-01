import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type EnvironmentThreadShell,
  resolveThreadProviderStack,
} from "@t3tools/client-runtime/state/models";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { useRouter } from "@tanstack/react-router";
import { type SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope } from "../../state/session";
import type { SidebarThreadSummary } from "../../types";
import { requestThreadAvatar } from "../threadAvatarDialogState";
import { getThreadAvatar, saveThreadAvatar } from "../../threadAvatars";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { RefObject } from "react";
import type { SidebarRowPage } from "./SidebarRowTargets";

export function useSidebarRowActions(
  projectGroupsRef: RefObject<readonly SidebarProjectSnapshot[]>,
  openProjectSettings: (group: SidebarProjectSnapshot, ref?: ScopedProjectRef) => void,
  router: ReturnType<typeof useRouter>,
  isMobile: boolean,
  setOpenMobile: (open: boolean) => void,
) {
  const setThreadTag = useOrchestrationCommand(threadEnvironment.setTag, {
    reportFailure: false,
  });
  const openEnvironment = useStableCallback((environmentId: EnvironmentId) => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({ to: "/environments/$environmentId", params: { environmentId } });
  });
  const openRowPage = useStableCallback((thread: SidebarThreadSummary, page: SidebarRowPage) => {
    const { environmentId, projectId } = thread;
    if (page === "environment") return openEnvironment(environmentId);
    if (page === "provider") {
      if (isMobile) setOpenMobile(false);
      void router.navigate({
        to: "/settings/providers",
        search: { environmentId, instanceId: resolveThreadProviderStack(thread).at(-1) },
      });
      return;
    }
    const projectGroup = projectGroupsRef.current.find((group) =>
      group.memberProjectRefs.some(
        (ref) => ref.environmentId === environmentId && ref.projectId === projectId,
      ),
    );
    if (projectGroup) openProjectSettings(projectGroup, { environmentId, projectId });
  });

  const editAvatar = async (
    thread: EnvironmentThreadShell,
    threadRef: ScopedThreadRef,
    configLoaded: boolean,
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    const currentTags = thread.source?.tags;
    const threadProjectGroup =
      projectGroupsRef.current.find((project) =>
        project.memberProjectRefs.some(
          (projectRef) =>
            projectRef.environmentId === thread.environmentId &&
            projectRef.projectId === thread.projectId,
        ),
      ) ?? null;
    const canWriteTags =
      configLoaded && readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
    const picked = await requestThreadAvatar({
      threadTitle: thread.title,
      current: getThreadAvatar(threadKey, currentTags),
      environmentId: threadRef.environmentId,
      threadId: threadRef.threadId,
      projectCwd: threadProjectGroup?.workspaceRoot ?? null,
      projectName: threadProjectGroup?.displayName ?? null,
      canUploadAsset: canWriteTags,
    });
    if (picked !== undefined) {
      await saveThreadAvatar({
        threadKey,
        currentTags,
        avatar: picked,
        setServerTag: canWriteTags
          ? (tag, tagged) =>
              setThreadTag({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId, tag, tagged },
              })
          : undefined,
      });
    }
  };
  return { editAvatar, openRowPage, openEnvironment };
}
