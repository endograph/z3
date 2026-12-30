import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { openAppLink } from "../../navigation/rootNavigation.ts";

/** Shows everyone's threads of one environment. */
export function viewEnvironment(environmentId: EnvironmentId) {
  openAppLink({ kind: "environment", environmentId });
}
