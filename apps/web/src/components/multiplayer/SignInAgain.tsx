import { routeHttpBaseUrl, typedAddressRoute } from "@t3tools/client-runtime/connection";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { joinRemedy, TRY_ANOTHER_EMAIL } from "@t3tools/client-runtime/member-join";
import {
  SIGN_IN_AGAIN,
  SIGN_IN_FAILURES,
  signInFailure,
  USE_LINK_OR_CODE,
} from "@t3tools/client-runtime/own-sign-in";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomSet } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useState } from "react";

import { browserEnroll, SIGN_IN_ONLY } from "../../cloud/memberDevice";
import { signInAgain } from "../../connection/onboarding";
import { isElectron } from "../../env";
import { holdSignInPage, PAIR_WITH_CODE } from "../../signInDestination";
import { useEnvironment } from "../../state/environments";
import { addEnvironmentPrefillAtom } from "../../state/linkedThreadView";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** What lets someone in again whose session has ended, where they can sign in with their email. */
export function SignInAgainButton({
  environmentId,
  variant = "outline",
}: {
  readonly environmentId: EnvironmentId;
  readonly variant?: "outline" | "ghost";
}) {
  const m = useMessages();
  const navigate = useNavigate();
  const environment = useEnvironment(environmentId);
  const openAddEnvironment = useAtomSet(addEnvironmentPrefillAtom);
  const signIn = useAtomCommand(signInAgain, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  if (!environment?.connection.signInRequired) return null;
  const { connection, entry, label } = environment;
  const isPage = entry.target._tag === "PrimaryConnectionTarget" && !isElectron;

  const run = async () => {
    if (isPage) {
      holdSignInPage(window.location.pathname);
      await browserEnroll(SIGN_IN_ONLY);
      return;
    }
    const result = await signIn(environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      throw squashAtomCommandFailure(result);
  };
  const start = () => {
    setBusy(true);
    void run()
      .catch((error: unknown) => {
        const refusal = signInFailure(error, connection.linksWork);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(SIGN_IN_AGAIN),
            description:
              refusal === null
                ? (thrownErrorMessage(error, m) ?? m(SIGN_IN_FAILURES.invalid))
                : m(refusal),
            ...(joinRemedy(refusal ?? error) === "other-email"
              ? { actionProps: { children: m(TRY_ANOTHER_EMAIL), onClick: start } }
              : {}),
          }),
        );
      })
      .finally(() => setBusy(false));
  };
  const takeLinkOrCode = () => {
    if (isPage) {
      holdSignInPage(window.location.pathname);
      window.location.assign(`/pair${PAIR_WITH_CODE}`);
      return;
    }
    const route = typedAddressRoute(entry);
    openAddEnvironment({
      environmentId,
      label,
      host: route === undefined ? null : routeHttpBaseUrl(route),
    });
    void navigate({ to: "/settings/connections" });
  };
  return (
    <>
      {connection.linksWork ? (
        <Button size="xs" variant="ghost" onClick={takeLinkOrCode}>
          {m(USE_LINK_OR_CODE)}
        </Button>
      ) : null}
      <Button size="xs" variant={variant} disabled={busy} onClick={start}>
        {m(SIGN_IN_AGAIN)}
      </Button>
    </>
  );
}
