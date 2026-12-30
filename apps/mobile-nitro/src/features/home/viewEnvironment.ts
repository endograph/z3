import { showEnvironment } from "@t3tools/client-runtime/state/thread-workspaces";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { openThreadList } from "../../navigation/rootNavigation.ts";
import { readPreferences, savePreferences } from "../../state/preferences.ts";

/** Shows everyone's threads of one environment. */
export function viewEnvironment(environmentId: EnvironmentId) {
  void savePreferences({
    threadListFilters: showEnvironment(readPreferences().threadListFilters, environmentId),
  });
  openThreadList();
}
