import { useEffect, useEffectEvent } from "react";

import { useWorkspaceTabControls } from "./WorkspaceTabsContext";
import type { WorkspaceTab } from "./workspace-tabs-state";

export function useScrollToTopOnReselect(tab: WorkspaceTab, scrollToTop: () => void) {
  const onTabReselected = useWorkspaceTabControls()?.onTabReselected;
  const scroll = useEffectEvent(scrollToTop);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native tab bar reports a repeated tap outside this list
  useEffect(() => onTabReselected?.(tab, () => scroll()), [onTabReselected, tab]);
}
