import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import {
  HostedPairingRouteSurface,
  PairingPendingSurface,
  PairingRouteSurface,
} from "../components/auth/PairingRouteSurface";
import { SharedPairing } from "../components/multiplayer/SharedPairing";
import { AccessEndedPage, ThreadInvitePage } from "../components/multiplayer/ThreadInvitePage";

import { PAIR_WITH_CODE, takeSignInDestination, takeSignInPath } from "../signInDestination";

export const Route = createFileRoute("/pair")({
  beforeLoad: async ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status === "hosted-pairing") {
      return {
        authGateState,
      };
    }

    if (authGateState.status === "authenticated") {
      const destination = takeSignInDestination();
      if (destination?.kind === "thread") {
        const { environmentId, threadId } = destination;
        throw redirect({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId },
          replace: true,
        });
      }
      if (destination?.kind === "environment") {
        const { environmentId } = destination;
        throw redirect({
          to: "/environments/$environmentId",
          params: { environmentId },
          replace: true,
        });
      }
    }
    // "guest" gets here only when a link on the guest page is preloaded. Sending it to "/" would
    // loop, because "/" sends it back here and a preload follows redirects without a limit.
    if (authGateState.status === "authenticated" || authGateState.status === "hosted-static") {
      throw redirect({ to: "/", replace: true });
    }
    return {
      authGateState,
    };
  },
  component: PairRouteView,
  pendingComponent: PairRoutePendingView,
});

function PairRouteView() {
  const router = useRouter();
  const [usesCode, setUsesCode] = useState(() => window.location.search === PAIR_WITH_CODE);
  const { authGateState } = Route.useRouteContext();

  if (!authGateState || authGateState.status === "guest") {
    return null;
  }

  if (authGateState.status === "hosted-pairing") {
    return <HostedPairingRouteSurface />;
  }

  const onAuthenticated = () => {
    // Recreate the connection so WebSocket and cached scopes use the new pairing cookie.
    router.history.replace(takeSignInPath());
    router.history.flush();
    window.location.reload();
  };

  if (authGateState.commons !== undefined && !usesCode) {
    return (
      <SharedPairing
        commons={authGateState.commons}
        onJoined={onAuthenticated}
        onUseCode={() => setUsesCode(true)}
      />
    );
  }

  if (authGateState.threadInvite !== undefined) {
    return <ThreadInvitePage invite={authGateState.threadInvite} onOpen={onAuthenticated} />;
  }

  if (authGateState.accessEnded === true) return <AccessEndedPage />;

  return (
    <PairingRouteSurface
      auth={authGateState.auth}
      onAuthenticated={onAuthenticated}
      {...(authGateState.errorMessage ? { initialErrorMessage: authGateState.errorMessage } : {})}
      {...(authGateState.commons === undefined
        ? {}
        : {
            onBackToSignIn: () => {
              // Otherwise a reload would show the form again.
              router.history.replace("/pair");
              setUsesCode(false);
            },
          })}
    />
  );
}

function PairRoutePendingView() {
  return <PairingPendingSurface />;
}
