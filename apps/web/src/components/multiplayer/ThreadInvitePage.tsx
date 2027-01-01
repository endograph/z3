import {
  enrollmentFailure,
  joinRemedy,
  TRY_ANOTHER_EMAIL,
} from "@t3tools/client-runtime/member-join";
import { ACCESS_ENDED, ACCESS_ENDED_DETAIL } from "@t3tools/client-runtime/state/thread-access";
import { msg, T, useMessages, Var } from "gt-react";
import { useEffect, useState } from "react";

import {
  browserEnroll,
  finishBrowserReturn,
  forgetBrowserReturn,
  isBackFromSignIn,
} from "../../cloud/memberDevice";
import type { CommonsLink } from "../../environments/primary";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { OpenChoices } from "./OpenChoices";
import { COMMONS_APP_NAME, commonsAppLink, readClientOs } from "./z3App";

/** Where someone invited to one thread says where to open it. */
export function ThreadInvitePage({
  invite,
  onOpen,
}: {
  readonly invite: CommonsLink;
  /** Goes on with the access this browser already has. */
  readonly onOpen: () => void;
}) {
  const m = useMessages();
  const [opening, setOpening] = useState(isBackFromSignIn);
  const [os] = useState(readClientOs);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const appLink = commonsAppLink(invite.url, os);
  const canStay = invite.joined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- goes on with the sign-in that a page load brought back, which no event here starts
  useEffect(() => {
    const stay = (reason: string | null) => {
      forgetBrowserReturn();
      setOpening(false);
      setFailure(reason);
    };
    finishBrowserReturn()?.then(
      (leaves) => leaves || stay(null),
      (error: unknown) => stay(enrollmentFailure(error, invite.token)),
    );
  }, [invite.token]);

  const signIn = () => {
    if (!window.isSecureContext) {
      setFailure(
        msg("Signing in only works on an https address. Ask for a link that starts with it."),
      );
      return;
    }
    setBusy(true);
    setFailure(null);
    void browserEnroll(invite.token).then(
      (left) => setBusy(left),
      (error: unknown) => {
        setBusy(false);
        setFailure(enrollmentFailure(error, invite.token));
      },
    );
  };

  if (opening) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          appName={COMMONS_APP_NAME}
          title={<T>Your email is confirmed</T>}
          description={<T>Opening the thread…</T>}
        />
      </StandalonePage>
    );
  }
  const remedy = failure === null ? null : joinRemedy(failure);
  const isOver = failure !== null && remedy === "other-link";
  return (
    <StandalonePage>
      <StandalonePageHeader
        appName={COMMONS_APP_NAME}
        title={isOver ? <bdi>{invite.name}</bdi> : <T>You are invited to a thread</T>}
        description={
          isOver ? (
            <span role="alert">{m(failure)}</span>
          ) : (
            <T>
              Someone shared one thread on{" "}
              <bdi>
                <Var>{invite.name}</Var>
              </bdi>{" "}
              with you. You can read it, not write in it. Sign in with the email address you were
              invited with.
            </T>
          )
        }
      />
      <div className="mt-6 flex flex-col gap-2 empty:hidden">
        {failure === null || isOver ? null : (
          <Alert variant="error" className="mb-2">
            <AlertDescription>{m(failure)}</AlertDescription>
          </Alert>
        )}
        {canStay ? (
          <>
            {isOver ? null : (
              <p className="text-sm text-muted-foreground">
                <T>
                  This browser already has access here. Using the invitation instead signs it out of
                  that.
                </T>
              </p>
            )}
            <Button size="xl" disabled={busy} onClick={onOpen}>
              <T>Continue with the access it has</T>
            </Button>
          </>
        ) : null}
        {isOver ? null : (
          <OpenChoices
            appLink={appLink}
            os={os}
            browserLabel={
              remedy === "other-email" ? (
                m(TRY_ANOTHER_EMAIL)
              ) : canStay ? (
                <T>Use the invitation instead</T>
              ) : (
                <T>Continue in browser</T>
              )
            }
            isRetry={remedy === "other-email"}
            hasLead={!canStay}
            disabled={busy}
            onBrowser={signIn}
          >
            <T>Then open this same link again. It keeps working.</T>
          </OpenChoices>
        )}
      </div>
    </StandalonePage>
  );
}

/** Stands where the pairing form would, which this person never had a code for. */
export function AccessEndedPage() {
  const m = useMessages();
  return (
    <StandalonePage>
      <StandalonePageHeader
        appName={COMMONS_APP_NAME}
        title={m(ACCESS_ENDED)}
        description={m(ACCESS_ENDED_DETAIL)}
      />
    </StandalonePage>
  );
}
