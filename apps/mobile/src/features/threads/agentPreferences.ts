import { environmentCatalog } from "../../connection/catalog";
import { emptyList, syncChatWorkspaces } from "@t3tools/client-runtime/state/thread-workspaces";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { newestAgentSidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { Preferences } from "../../persistence/mobile-preferences";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentServerConfigsAtom } from "../../state/server";

function changes(preferences: Preferences) {
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  const newest = newestAgentSidebarRowLayout(
    configs.values(),
    preferences.threadRowLayoutSetAt ?? "",
  );
  const current = preferences.threadListFilters ?? emptyList;
  const next = syncChatWorkspaces(
    current,
    configs,
    appAtomRegistry.get(environmentCatalog.catalogValueAtom),
  );
  return {
    ...(newest ? { threadRowLayout: newest.layout, threadRowLayoutSetAt: newest.setAt } : {}),
    ...(current === next ? {} : { threadListFilters: next }),
  };
}
export function installAgentPreferences(): () => void {
  let saving = false;
  const adopt = () => {
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    if (
      saving ||
      !AsyncResult.isSuccess(preferences) ||
      !Object.keys(changes(preferences.value)).length
    )
      return;
    saving = true;
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, { transform: changes }).then(
      (result) => {
        saving = false;
        if (AsyncResult.isSuccess(result)) adopt();
      },
    );
  };
  const unsubscribes = [
    appAtomRegistry.subscribe(environmentServerConfigsAtom, adopt, { immediate: true }),
    appAtomRegistry.subscribe(mobilePreferencesAtom, adopt),
    appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, adopt),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
