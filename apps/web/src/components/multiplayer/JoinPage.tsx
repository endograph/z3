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
      <Button
        className="mt-6"
        disabled={state.step === "joining"}
        onClick={() => {
          stripPairingTokenFromUrl();
          join();
        }}
      >
        {gt({ context: "verb, accept an invitation" })`Join`}
      </Button>
    </StandalonePage>
  );
}
