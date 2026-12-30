import { rootNavigationRef } from "../../../lib/rootNavigation";
import { resetRootStack } from "../../../lib/root-stack-reset";

const threadTabSelectors = new Set<() => void>();

/** Tab state lives inside the navigator; its provider registers here for callers outside it. */
export function registerThreadTabSelector(select: () => void) {
  threadTabSelectors.add(select);
  return () => void threadTabSelectors.delete(select);
}

/** Shows the thread list from anywhere, the Tide card included, whatever was open before. */
export function showThreadList() {
  if (!rootNavigationRef.isReady()) return;
  for (const select of threadTabSelectors) select();
  resetRootStack(rootNavigationRef, (state) => ({
    ...state,
    index: 0,
    routes: [state.routes.find((route) => route.name === "Home") ?? { name: "Home" }],
  }));
}
