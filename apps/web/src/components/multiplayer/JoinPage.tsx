import { invitationAppLink, JOIN_PAGE } from "@t3tools/client-runtime/member-link";
import { buildPairingAppLink, setPairingTokenOnUrl } from "@t3tools/shared/remote";
import { useGT, Var, T } from "gt-react";
import { useState } from "react";

import {
  peekPairingTokenFromUrl,
  resolvePrimaryEnvironmentHttpUrl,
  stripPairingTokenFromUrl,
  submitServerAuthCredential,
} from "~/environments/primary";
import { Button } from "../ui/button";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { InvitationDetails } from "./InvitationDetails";
import { useJoin } from "./useJoin";

/** Opened from an invitation by a browser that has no session here yet. */
export function JoinPage() {
  const gt = useGT();
  const [invitation] = useState(() => {
    const token = peekPairingTokenFromUrl();
    const origin = new URL(resolvePrimaryEnvironmentHttpUrl("/")).origin;
    return { origin, token };
  });
  const { state, join } = useJoin({
    origin: invitation.origin,
    invitation: invitation.token ? { origin: invitation.origin, token: invitation.token } : null,
    admit: async (credential) => {
      await submitServerAuthCredential(credential);
      window.location.replace("/");
    },
  });
  if (state.step === "reading") return null;
  if (state.step === "waiting") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={gt`Waiting for approval`}
          description={gt`Read this code to the person who invited you. They approve this device once it matches.`}
        />
        <p className="mt-6 font-mono text-3xl tracking-widest" data-join-code>
          {state.code}
        </p>
      </StandalonePage>
    );
  }
  if (state.step === "refused") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={gt`This invitation does not work`}
          description={state.message}
        />
      </StandalonePage>
    );
  }
  const { origin, token } = invitation;
  const desktopMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints === 0;
  const appUrl =
    token &&
    (desktopMac
      ? buildPairingAppLink(setPairingTokenOnUrl(new URL(JOIN_PAGE, origin), token).href).replace(
          /^t3code:/,
          "z3:",
        )
      : invitationAppLink({ origin, token }));
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Join ${{ environment: state.invitation.environment }}`}
        description={
          <T>
            <Var>{state.invitation.owner}</Var> invites you to work together here.
          </T>
        }
      />
      <div className="mt-6">
        <InvitationDetails invitation={state.invitation} />
      </div>
      <div className="mt-6 flex flex-wrap gap-2">
        {appUrl && state.step === "invited" ? (
          <Button render={<a href={appUrl} rel="noreferrer" />}>
            {gt`Open in ${{ app: "Z3" }}`}
          </Button>
        ) : null}
        <Button
          variant="outline"
          disabled={state.step === "joining"}
          onClick={() => {
            stripPairingTokenFromUrl();
            join();
          }}
        >
          {gt`Join in browser`}
        </Button>
      </div>
    </StandalonePage>
  );
}
