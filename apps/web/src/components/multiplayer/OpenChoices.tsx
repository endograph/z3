import type { ClientOs } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  COMMONS_APP_NAME,
  COMMONS_MAC_DOWNLOAD,
  COMMONS_TESTFLIGHT_URL,
  whenAppStaysClosed,
} from "./z3App";

/**
 * Where to go on from an invitation: in this browser, or in the app where there is one for this
 * device. Only an iPhone or iPad leads with the app.
 */
export function OpenChoices({
  appLink,
  os,
  browserLabel,
  isRetry = false,
  hasLead = true,
  disabled,
  onBrowser,
  children,
}: {
  readonly appLink: string | null;
  readonly os: ClientOs;
  readonly browserLabel: ReactNode;
  /** The browser comes first once its button says how to get past an error. */
  readonly isRetry?: boolean;
  /** False below another choice that is more likely the right one. */
  readonly hasLead?: boolean;
  readonly disabled: boolean;
  readonly onBrowser: () => void;
  /** What to do once they have the app. */
  readonly children: ReactNode;
}) {
  const [help, setHelp] = useState<"get" | "stuck" | null>(null);
  const style = (isFirst: boolean) =>
    isFirst && hasLead
      ? ({ size: "xl", variant: "default" } as const)
      : ({ size: "lg", variant: "outline" } as const);
  const browserFirst = appLink === null || os !== "iOS" || isRetry;
  const browser = (
    <Button
      {...style(browserFirst)}
      disabled={disabled}
      onClick={() => {
        setHelp(null);
        onBrowser();
      }}
    >
      {browserLabel}
    </Button>
  );
  if (appLink === null) return browser;
  return (
    <>
      {browserFirst ? browser : null}
      <Button
        {...style(!browserFirst)}
        render={<a href={appLink} rel="noreferrer" />}
        onClick={() => whenAppStaysClosed(() => setHelp("stuck"))}
      >
        <T>Open in Z3</T>
      </Button>
      {browserFirst ? null : browser}
      <Button
        size="lg"
        variant="ghost-muted"
        aria-expanded={help !== null}
        onClick={() => setHelp(help === "get" ? null : "get")}
      >
        <T>Get the app</T>
      </Button>
      <div aria-live="polite">
        {help === null ? null : (
          <GetTheApp os={os} stuck={help === "stuck"}>
            {children}
          </GetTheApp>
        )}
      </div>
    </>
  );
}

function GetTheApp({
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
