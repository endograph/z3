import { useAtomSet } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  type EnvironmentConnectionPresentation,
  routeHttpBaseUrl,
  typedAddressRoute,
} from "@t3tools/client-runtime/connection";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  SIGN_IN_AGAIN,
  SIGN_IN_FAILURES,
  USE_LINK_OR_CODE,
} from "@t3tools/client-runtime/own-sign-in";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { signInAgain } from "../../connection/onboarding";
import type { MessageResolver } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { useAtomCommand } from "../../state/use-atom-command";
import { linkedEnvironmentPrefillAtom } from "../connection/linkedEnvironmentPrefill";

type Connection = Pick<EnvironmentConnectionPresentation, "linksWork" | "signInRequired">;

/** The button for someone whose session has ended, or null where a plain retry may help. */
export const signInAgainLabel = (connection: Connection, m: MessageResolver): string | null =>
  connection.signInRequired ? m(SIGN_IN_AGAIN) : null;

/** Opens the form for a new link or code to an environment that this app has already. */
export function useTakeLinkOrCode() {
  const navigation = useNavigation();
  const setPrefill = useAtomSet(linkedEnvironmentPrefillAtom);
  return (environmentId: EnvironmentId) => {
    const entry = appAtomRegistry
      .get(environmentCatalog.catalogValueAtom)
      .entries.get(environmentId);
    if (entry === undefined) return;
    const route = typedAddressRoute(entry);
    setPrefill({
      environmentId,
      label: entry.target.label,
      host: route === undefined ? null : routeHttpBaseUrl(route),
    });
    navigation.navigate("ConnectionsNew", { linked: environmentId });
  };
}

/** Lets someone sign in again with their email, and offers the other way in where that fails. */
export function useSignInAgain() {
  const m = useMessages();
  const takeLinkOrCode = useTakeLinkOrCode();
  const run = useAtomCommand(signInAgain, { reportFailure: false });
  return async (environmentId: EnvironmentId, { linksWork }: Connection) => {
    const result = await run(environmentId);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const title = m(SIGN_IN_AGAIN);
    const message =
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(SIGN_IN_FAILURES.invalid);
    if (!linksWork) return Dialog.alert(title, message);
    void Dialog.confirm({
      title,
      message,
      confirmText: m(USE_LINK_OR_CODE),
      onConfirm: () => takeLinkOrCode(environmentId),
    });
  };
}
