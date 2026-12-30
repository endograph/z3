import { emptyList, showEnvironment } from "@t3tools/client-runtime/state/thread-workspaces";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";

/** Shows everyone's threads of one environment. Reads the filter when pressed, not in each row. */
export function useViewEnvironment() {
  const selectTab = useSelectWorkspaceTab();
  const save = useAtomCommand(saveMobilePreferences);
  return (environmentId: EnvironmentId) => {
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    const list = AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadListFilters ?? emptyList)
      : emptyList;
    void save({ threadListFilters: showEnvironment(list, environmentId) });
    selectTab("threads");
  };
}
