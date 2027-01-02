import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  modelUpgradeCopy,
  type ModelUpgradeOffer,
} from "@t3tools/client-runtime/state/model-upgrades";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useLocale, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { modelUpgrades } from "../../state/modelUpgrades";

/** Asks once whether to move to a new version of a model in use, and opens the thread that does. */
export function ModelUpgradeCoordinator(props: { readonly openPath: (path: string) => void }) {
  const m = useMessages();
  const locale = useLocale();
  const copy = useEffectEvent((offer: ModelUpgradeOffer) => modelUpgradeCopy(offer, m, locale));
  const open = useEffectEvent(({ environmentId, threadId }: ScopedThreadRef) =>
    props.openPath(`/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`),
  );
  const fail = useEffectEvent((error: unknown) =>
    Dialog.alert(
      m(msg("Could not start the upgrade")),
      thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    ),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the environments' models and answers for as long as the app is open
  useEffect(
    () =>
      modelUpgrades.start(appAtomRegistry, {
        ask: (offer) => {
          const { title, message, confirm, cancel } = copy(offer);
          return new Promise((resolve) =>
            Dialog.alert(
              title,
              message,
              [
                { text: cancel, style: "cancel", onPress: () => resolve(false) },
                { text: confirm, isPreferred: true, onPress: () => resolve(true) },
              ],
              // Android closes an alert that another one replaces, which is no answer.
              { cancelable: false, onDismiss: () => resolve(null) },
            ),
          );
        },
        title: (offer) => copy(offer).threadTitle,
        started: open,
        failed: fail,
      }),
    [],
  );
  return null;
}
