import type { HistoryState, RegisteredRouter } from "@tanstack/react-router";
import type { ComposerThreadTarget } from "../composerDraftStore";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { onNavigationBlocked } from "./navigationBlockers";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

export async function navigateWithFileDrop(
  router: RegisteredRouter,
  target: ComposerThreadTarget,
  files: File[],
  navigate: (state: HistoryState) => Promise<void>,
) {
  const { queuePendingFileDrop, clearPendingFileDrop } = useSidebarPendingFileDropStore.getState();
  const location =
    typeof target === "string"
      ? ({ to: "/draft/$draftId", params: { draftId: target } } as const)
      : ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) } as const);
  const landedBefore = router.buildLocation(location).pathname === router.state.location.pathname;
  if (landedBefore) {
    queuePendingFileDrop({ target, files });
    return;
  }

  // Hand files to the composer only once this drop's own history entry commits. Wait on that
  // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
  // and settles it early when a later navigation starts.
  const navigationId = `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;
  const settled = Promise.withResolvers<void>();
  let queuedId: string | null = null;
  const unsubscribeCommit = router.history.subscribe(({ location }) => {
    if (location.state.sidebarFileDropId !== navigationId) return;
    if (queuedId === null) queuedId = queuePendingFileDrop({ target, files });
    settled.resolve();
  });
  const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
    if (state.sidebarFileDropId === navigationId) settled.resolve();
  });
  const state = { sidebarFileDropId: navigationId };
  const navigation = navigate(state);
  navigation.catch(() => {
    if (queuedId !== null) clearPendingFileDrop(queuedId);
    settled.resolve();
  });
  await settled.promise;
  unsubscribeCommit();
  unsubscribeBlocked();
}
