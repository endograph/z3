import { isEnrollmentCode } from "@t3tools/client-runtime/member-enrollment";
import {
  enrollmentRefusal,
  JOIN_LINK_SPENT,
  JOIN_UNREACHABLE,
} from "@t3tools/client-runtime/member-join";
import type { ClientOs } from "@t3tools/contracts/baseSchemas";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { browserEnroll, browserReturn, memberDevice } from "../../cloud/memberDevice";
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
import { offerAnotherDevice } from "./addDeviceOfferStorage";
import { sharedPairingUrl } from "./pairingLinks";
import { SharedEnvironmentNote } from "./SharedEnvironmentNote";
import {
  COMMONS_APP_NAME,
  COMMONS_MAC_DOWNLOAD,
  COMMONS_TESTFLIGHT_URL,
  commonsAppLink,
  isHandheld,
  readClientOs,
  whenAppStaysClosed,
} from "./z3App";

/**
 * Where a link into a commons waits until its person says where to use it, since joining uses it
 * up. Nothing here may send the token before "Use the browser" is pressed.
 */
export function SharedPairing({
  commons,
  onJoined,
}: {
  readonly commons: CommonsLink;
  readonly onJoined: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [resume] = useState(browserReturn);
  const [os] = useState(readClientOs);
  const [help, setHelp] = useState<"get" | "stuck" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const code = resume?.code ?? commons.token;
  const appLink = resume ? null : commonsAppLink(commons.url, os);
  const showsQrCode =
    !resume && !isHandheld(os) && !isLocalLoopbackHost(new URL(commons.url).hostname);

  const joinHere = async () => {
    if (isEnrollmentCode(code)) return browserEnroll(code, resume);
    await submitServerAuthCredential(code);
    offerAnotherDevice();
    onJoined();
  };
  const joinInBrowser = () => {
    setBusy(true);
    setHelp(null);
    setFailure(null);
    void joinHere().catch((error: unknown) => {
      const reason = isEnrollmentCode(code)
        ? enrollmentRefusal(code)
        : isPairingCredentialRejected(error)
          ? JOIN_LINK_SPENT
          : JOIN_UNREACHABLE;
      if (commons.joined && reason === JOIN_LINK_SPENT) return onJoined();
      setBusy(false);
      setFailure(m(reason));
    });
  };
  const browserButton = (
    <Button
      size={appLink === null ? "xl" : "lg"}
      variant={appLink === null ? "default" : "ghost-muted"}
      disabled={busy}
      onClick={joinInBrowser}
    >
      {resume ? (
        gt`Continue`
      ) : appLink === null ? (
        <T>Use the browser</T>
      ) : (
        <T>Use the browser instead</T>
      )}
    </Button>
  );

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
          resume ? (
            <T>Your email is confirmed. One more step and you're in.</T>
          ) : (
            <>
              <T>
                This link lets one of your devices into a commons, a private place where invited
                people work together with AI agents.
              </T>
              {appLink !== null || showsQrCode ? (
                <>
                  {" "}
                  <T>Where do you want to use it?</T>
                </>
              ) : null}
            </>
          )
        }
      />
      <div className="mt-6 flex flex-col gap-6 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {appLink === null ? null : (
            <>
              <Button
                size="xl"
                render={<a href={appLink} rel="noreferrer" />}
                onClick={() => whenAppStaysClosed(() => setHelp("stuck"))}
              >
                <T>Open the app</T>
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
                    <T>
                      Then open this same link again. Looking at this page does not use it up. If it
                      has expired by then, ask for a new one.
                    </T>
                    {help === "stuck" ? null : (
                      <span className="mt-2 block">
                        <T>Already have it? Choose “Open the app”.</T>
                      </span>
                    )}
                  </GetTheApp>
                )}
              </div>
            </>
          )}
          {browserButton}
          {failure === null ? null : (
            <Alert variant="error">
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          )}
        </div>
        {showsQrCode ? (
          <div className="flex items-center gap-4 sm:w-40 sm:flex-col sm:gap-2 sm:text-center">
            <QRCodeSvg
              value={sharedPairingUrl(commons.url)}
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
      <div className="mt-6 flex flex-col items-start gap-3 border-t border-border/70 pt-4">
        <SharedEnvironmentNote joining />
        {isEnrollmentCode(code) && window.isSecureContext && !resume ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              void memberDevice()
                .identity()
                .then((key) => copyToClipboard(key.id))
                .catch(() => setFailure(gt`Could not copy your public key.`))
            }
          >
            {isCopied ? gt`Copied` : gt`Copy my public key`}
          </Button>
        ) : null}
      </div>
    </StandalonePage>
  );
}

export function GetTheApp({
  os,
  stuck,
  children,
}: {
  readonly os: ClientOs;
  readonly stuck: boolean;
  /** What to do once they have it. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <Alert>
      <AlertDescription>
        {stuck ? (
          <p className="text-foreground">
            <T>
              Didn't open? If your browser asks, choose Open. If not, you may not have the{" "}
              <Var>{COMMONS_APP_NAME}</Var> app yet.
            </T>
          </p>
        ) : null}
        {os !== "iOS" ? (
          <p className="py-1">
            <Button size="sm" variant="outline" render={<a href={COMMONS_MAC_DOWNLOAD.url} />}>
              {gt`Download ${{ label: COMMONS_MAC_DOWNLOAD.label }}`}
            </Button>
          </p>
        ) : COMMONS_TESTFLIGHT_URL === null ? (
          <p>
            <T>
              Ask the person who invited you for the <Var>{COMMONS_APP_NAME}</Var> app. They send
              you an invitation from TestFlight, which installs it.
            </T>
          </p>
        ) : (
          <>
            <p className="py-1">
              <Button size="sm" variant="outline" render={<a href={COMMONS_TESTFLIGHT_URL} />}>
                <T>Get it on TestFlight</T>
              </Button>
            </p>
            <p>
              <T>
                TestFlight is Apple's app for early versions. If you don't have it yet, install it
                first.
              </T>
            </p>
          </>
        )}
        <p>{children}</p>
        {os === "iOS" ? null : (
          <p>
            <T>On a Mac with an Intel processor, use the browser.</T>
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}
