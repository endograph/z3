import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { syncChatWorkspaces } from "@t3tools/client-runtime/state/thread-workspaces";
import { newestAgentSidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";

import { readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";

export function installAgentPreferences(): () => void {
  const adopt = () => {
    const configs = appAtomRegistry.get(environmentServerConfigsAtom);
    const preferences = readPreferences();
    const newest = newestAgentSidebarRowLayout(configs.values(), preferences.threadRowLayoutSetAt);
    const next = syncChatWorkspaces(
      preferences.threadListFilters,
      configs,
      appAtomRegistry.get(environmentCatalog.catalogValueAtom),
    );
    if (!newest && next === preferences.threadListFilters) return;
    void savePreferences({
      ...(newest ? { threadRowLayout: newest.layout, threadRowLayoutSetAt: newest.setAt } : {}),
      threadListFilters: next,
    });
  };
  adopt();
  const stopConfigs = appAtomRegistry.subscribe(environmentServerConfigsAtom, adopt);
  const stopCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, adopt);
  return () => {
    stopConfigs();
    stopCatalog();
  };
}
