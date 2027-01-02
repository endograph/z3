import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { modelUpgradeCopy } from "@t3tools/client-runtime/state/model-upgrades";
import { useNavigate } from "@tanstack/react-router";
import { msg, useLocale, useMessages } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { requestConfirmDialog } from "../confirmDialog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { modelUpgrades } from "../state/modelUpgrades";
import { buildThreadRouteParams } from "../threadRoutes";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

/** Asks once whether to move to a new version of a model in use, and opens the thread that does. */
export function ModelUpgradeCoordinator() {
  const m = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const copy = useEffectEvent((offer: Parameters<typeof modelUpgradeCopy>[0]) =>
    modelUpgradeCopy(offer, m, locale),
  );
  const open = useEffectEvent((ref: ReturnType<typeof scopeThreadRef>) =>
    navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
  );
  const fail = useEffectEvent((error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not start the upgrade")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    ),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the environments' models and answers for as long as the app is open
  useEffect(
    () =>
      modelUpgrades.start(appAtomRegistry, {
        ask: async (offer, signal) => {
          const { title, message, confirm, cancel } = copy(offer);
          return (
            (await requestConfirmDialog(message, {
              title,
              confirmLabel: confirm,
              cancelLabel: cancel,
              signal,
            })) ?? null
          );
        },
        title: (offer) => copy(offer).threadTitle,
        started: (ref) => void open(ref),
        failed: fail,
      }),
    [],
  );
  return null;
}
