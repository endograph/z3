import { useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  presentConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { useAtomCommand } from "../../state/use-atom-command";
import { useConfirmEmail } from "../multiplayer/EmailRule";

export function useRetryEnvironment() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const retryNow = useAtomCommand(environmentCatalog.retryNow, "environment retry");
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled, "environment toggle");
  const confirmEmail = useConfirmEmail();

  return (environmentId: EnvironmentId) => {
    // A retry does nothing while the environment is switched off.
    if (catalog.entries.get(environmentId)?.enabled === false)
      return setEnabled({ environmentId, enabled: true });
    const state = AsyncResult.getOrElse(
      appAtomRegistry.get(environmentCatalog.stateAtom(environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    // Nor would one help where the commons wants a confirmed email first.
    return presentConnectionState(state).emailRequired
      ? confirmEmail(environmentId)
      : retryNow(environmentId);
  };
}
