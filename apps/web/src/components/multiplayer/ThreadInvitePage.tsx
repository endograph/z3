import { enrollmentRefusal } from "@t3tools/client-runtime/member-join";
import { signInFailure } from "@t3tools/client-runtime/own-sign-in";
import { ACCESS_ENDED, ACCESS_ENDED_DETAIL } from "@t3tools/client-runtime/state/thread-access";
import { T, useGT, useMessages, Var } from "gt-react";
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
import { GetTheApp } from "./SharedPairing";
import { COMMONS_APP_NAME, commonsAppLink, readClientOs, whenAppStaysClosed } from "./z3App";

/** Where someone invited to one thread says where to open it. */
export function ThreadInvitePage({
  invite,
  onOpen,
}: {
  readonly invite: CommonsLink;
  /** Goes on with the access this browser already has. */
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [opening, setOpening] = useState(isBackFromSignIn);
  const [os] = useState(readClientOs);
  const [help, setHelp] = useState<"get" | "stuck" | null>(null);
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
      (error: unknown) => stay(m(signInFailure(error) ?? enrollmentRefusal(invite.token))),
    );
  }, [invite.token, m]);

  const signIn = () => {
    setHelp(null);
    if (!window.isSecureContext) {
      setFailure(
        gt`Signing in only works on an https address. Ask for a link that starts with it.`,
      );
      return;
    }
    setBusy(true);
    setFailure(null);
    void browserEnroll(invite.token).then(
      (left) => setBusy(left),
      (error: unknown) => {
        setBusy(false);
        setFailure(m(signInFailure(error) ?? enrollmentRefusal(invite.token)));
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
  return (
    <StandalonePage>
      <StandalonePageHeader
        appName={COMMONS_APP_NAME}
        title={<T>You are invited to a thread</T>}
        description={
          <T>
            Someone shared one thread on{" "}
            <bdi>
              <Var>{invite.name}</Var>
            </bdi>{" "}
            with you. You can read it, not write in it. Sign in with the email address you were
            invited with.
          </T>
        }
      />
      <div className="mt-6 flex flex-col gap-2">
        {canStay ? (
          <>
            <p className="text-sm text-muted-foreground">
              <T>
                This browser already has access here. Using the invitation instead signs it out of
                that.
              </T>
            </p>
            <Button size="xl" disabled={busy} onClick={onOpen}>
              <T>Continue with the access it has</T>
            </Button>
          </>
        ) : null}
        {appLink === null ? null : (
          <>
            <Button
              size={canStay ? "lg" : "xl"}
              variant={canStay ? "outline" : "default"}
              render={<a href={appLink} rel="noreferrer" />}
              onClick={() => whenAppStaysClosed(() => setHelp("stuck"))}
            >
              <T>
                Open in <Var>{COMMONS_APP_NAME}</Var>
              </T>
            </Button>
            <Button
              size="lg"
              variant="outline"
              aria-expanded={help !== null}
              onClick={() => setHelp(help === "get" ? null : "get")}
            >
              <T>Get the app</T>
            </Button>
            <div aria-live="polite">
              {help === null ? null : (
                <GetTheApp os={os} stuck={help === "stuck"}>
                  <T>Then open this same link again. It keeps working.</T>
                </GetTheApp>
              )}
            </div>
          </>
        )}
        <Button
          size={appLink === null && !canStay ? "xl" : "lg"}
          variant={appLink === null && !canStay ? "default" : "ghost-muted"}
          disabled={busy}
          onClick={signIn}
        >
          {canStay ? <T>Use the invitation instead</T> : <T>Continue in browser</T>}
        </Button>
        {failure === null ? null : (
          <Alert variant="error">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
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
