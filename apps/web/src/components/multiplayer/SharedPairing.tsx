import { isEnrollmentCode } from "@t3tools/client-runtime/member-enrollment";
import {
  enrollmentFailure,
  JOIN_UNREACHABLE,
  joinIntro,
  joinRemedy,
  TRY_ANOTHER_EMAIL,
} from "@t3tools/client-runtime/member-join";
import {
  SIGN_IN_FAILURES,
  signInFailure,
  USE_LINK_OR_CODE,
} from "@t3tools/client-runtime/own-sign-in";
import { destinationPath } from "@t3tools/shared/destinationLinks";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { COMMONS_SIGN_IN_CODE } from "@t3tools/shared/remote";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import {
  browserEnroll,
  finishBrowserReturn,
  forgetBrowserReturn,
  isBackFromSignIn,
  memberDevice,
  SIGN_IN_ONLY,
} from "../../cloud/memberDevice";
import {
  type CommonsLink,
  isPairingCredentialRejected,
  submitServerAuthCredential,
} from "../../environments/primary";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { QRCodeSvg } from "../ui/qr-code";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { openCommonsWorkspace } from "../../chatWorkspaceStorage";
import { offerAnotherDevice } from "./addDeviceOfferStorage";
import { OpenChoices } from "./OpenChoices";
import { sharedPairingUrl } from "./pairingLinks";
import { SharedEnvironmentNote } from "./SharedEnvironmentNote";
import {
  COMMONS_APP_NAME,
  commonsAppLink,
  destinationAppLink,
  isHandheld,
  readClientOs,
} from "./z3App";

/**
 * Where a link into a commons waits until its person says where to use it, since joining uses it
 * up. Nothing here may send the token before "Continue in browser" is pressed.
 */
export function SharedPairing({
  commons,
  onJoined,
  onUseCode,
}: {
  readonly commons: CommonsLink;
  readonly onJoined: () => void;
  /** Shows the form for a link or code. */
  readonly onUseCode: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  // Coming back from the sign-in service needs no further press.
  const [isBack, setIsBack] = useState(isBackFromSignIn);
  const [os] = useState(readClientOs);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const { destination, emailSignIn = false, ownSignIn = false, signedOut = false } = commons;
  const code = signedOut ? SIGN_IN_ONLY : commons.token;
  const signsIn = isEnrollmentCode(code) || code === SIGN_IN_ONLY;
  const appLink = destination
    ? destinationAppLink(destination, os)
    : commonsAppLink(commons.url, os);
  const showsQrCode = !isHandheld(os) && !isLocalLoopbackHost(new URL(commons.url).hostname);

  const joinHere = async () => {
    if (signsIn) {
      if (!(await browserEnroll(code, undefined, commons.environmentId))) setBusy(false);
      return;
    }
    await submitServerAuthCredential(code);
    if (commons.environmentId) openCommonsWorkspace(commons.environmentId);
    offerAnotherDevice();
    onJoined();
  };
  /** `unnamed` is for an error that gives no reason. Without it the link itself is to blame. */
  const refusalOf = (error: unknown, unnamed?: string) =>
    unnamed !== undefined && signInFailure(error) === null
      ? unnamed
      : enrollmentFailure(error, signedOut ? COMMONS_SIGN_IN_CODE : code, !ownSignIn);
  const fail = (reason: string) => {
    // Someone who is in already has somewhere to go.
    if (commons.joined && joinRemedy(reason) === "other-link") return onJoined();
    setBusy(false);
    setFailure(reason);
  };
  const onReturned = useEffectEvent((error?: unknown) => {
    forgetBrowserReturn();
    setIsBack(false);
    if (error !== undefined) fail(refusalOf(error, SIGN_IN_FAILURES.invalid));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- goes on with the sign-in that a page load brought back, which no event here starts
  useEffect(() => {
    if (!isBackFromSignIn()) return;
    finishBrowserReturn()?.then(
      (leaves) => leaves || onReturned(),
      (error: unknown) => onReturned(error),
    );
  }, []);

  const joinInBrowser = () => {
    setBusy(true);
    setFailure(null);
    void joinHere().catch((error: unknown) =>
      fail(
        signsIn
          ? refusalOf(error, ownSignIn || signedOut ? SIGN_IN_FAILURES.invalid : undefined)
          : isPairingCredentialRejected(error)
            ? SIGN_IN_FAILURES.link_invalid
            : JOIN_UNREACHABLE,
      ),
    );
  };

  if (isBack) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          appName={COMMONS_APP_NAME}
          title={<T>You are signed in</T>}
          description={<T>Opening the commons…</T>}
        />
      </StandalonePage>
    );
  }
  const remedy = failure === null ? null : joinRemedy(failure);
  if (failure !== null && remedy === "other-link") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          appName={COMMONS_APP_NAME}
          title={<bdi className="wrap-anywhere">{commons.name}</bdi>}
          description={<span role="alert">{m(failure)}</span>}
        />
      </StandalonePage>
    );
  }
  // Someone with an email needs no key, unless the owner let them in by it.
  const offersKey =
    signsIn &&
    !signedOut &&
    !ownSignIn &&
    (!emailSignIn || failure !== null) &&
    window.isSecureContext;
  const offersCode = signedOut && !ownSignIn;
  return (
    <StandalonePage>
      <StandalonePageHeader
        appName={COMMONS_APP_NAME}
        title={
          <span className="wrap-anywhere">
            <T>
              Welcome to{" "}
              <bdi>
                <Var>{commons.name}</Var>
              </bdi>
            </T>
          </span>
        }
        description={
          destination ? (
            <T>Sign in to open this link. It opens only for people who already have access.</T>
          ) : signedOut ? (
            <T>Sign in to go on. It opens only for people its owner invited.</T>
          ) : (
            joinIntro(code, commons, m)
          )
        }
      />
      <div className="mt-6 flex flex-col gap-6 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {failure === null ? null : (
            <Alert variant="error" className="mb-2">
              <AlertDescription>{m(failure)}</AlertDescription>
            </Alert>
          )}
          <OpenChoices
            appLink={appLink}
            os={os}
            browserLabel={
              remedy === "other-email" ? m(TRY_ANOTHER_EMAIL) : <T>Continue in browser</T>
            }
            isRetry={remedy === "other-email"}
            disabled={busy}
            onBrowser={joinInBrowser}
          >
            {destination ? (
              <T>Then open this same link again.</T>
            ) : (
              <T>
                Then open this same link again. Looking at this page does not use it up. If it has
                expired by then, ask for a new one.
              </T>
            )}
          </OpenChoices>
        </div>
        {showsQrCode ? (
          <div className="flex items-center gap-4 sm:w-40 sm:flex-col sm:gap-2 sm:text-center">
            <QRCodeSvg
              value={
                destination
                  ? new URL(commons.url).origin + destinationPath(destination)
                  : sharedPairingUrl(commons.url)
              }
              size={128}
              marginSize={2}
              level="M"
              title={gt`Code with this link, for your phone`}
              className="shrink-0"
            />
            <p className="text-xs text-muted-foreground">
              <T>On your phone instead? Point its camera at this code.</T>
            </p>
          </div>
        ) : null}
      </div>
      <div className="mt-6 flex flex-col items-start gap-3">
        <SharedEnvironmentNote joining />
        {offersCode ? (
          <Button size="xs" variant="ghost-muted" className="-ms-2" onClick={onUseCode}>
            {m(USE_LINK_OR_CODE)}
          </Button>
        ) : null}
        {offersKey ? (
          <Button
            size="xs"
            variant="ghost-muted"
            className="-ms-2"
            onClick={() =>
              void memberDevice()
                .identity()
                .then((key) => copyToClipboard(key.id))
                .catch(() => setFailure(msg("Could not copy your public key.")))
            }
          >
            {isCopied ? gt`Copied` : gt`Copy my public key`}
          </Button>
        ) : null}
      </div>
    </StandalonePage>
  );
}
