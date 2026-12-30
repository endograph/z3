/** The sign-in screens of the private beta. Temporary: see `cloud/betaPass.ts`. */
import {
  BETA_COPY,
  mayNeedOwnerJoin,
  ownerJoinAddress,
} from "@t3tools/client-runtime/beta-sign-in";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ClientOs, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import { parseDestinationPath } from "@t3tools/shared/destinationLinks";
import {
  buildThreadInviteUrl,
  COMMONS_LINK_PATH,
  getPairingTokenFromUrl,
  isThreadInviteToken,
} from "@t3tools/shared/remote";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useId, useState, useSyncExternalStore } from "react";

import { betaPageHref, betaPass, betaSignIn, holdLinks } from "../../cloud/betaPass";
import { requestConfirmDialog } from "../../confirmDialog";
import { connectPairing } from "../../connection/onboarding";
import { isElectron } from "../../env";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import {
  getDesktopUpdateButtonTooltip,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";
import { DesktopUpdateStatusIcon } from "../sidebar/DesktopUpdateStatusIcon";
import { confirmAndInstallLocalUpdate, downloadLocalUpdate } from "../sidebar/SidebarUpdatePill";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { MultiplayerItemRow } from "./MultiplayerItemRow";
import { GetTheApp } from "./SharedPairing";
import { useMultiplayerAction } from "./useMultiplayerAction";
import {
  COMMONS_APP_NAME,
  commonsAppLink,
  destinationAppLink,
  readClientOs,
  whenAppStaysClosed,
} from "./z3App";

export const useBetaSignIn = () => useSyncExternalStore(betaSignIn.subscribe, betaSignIn.view);

function HeldLinks() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser hands the finished sign-in to the desktop bridge
  useEffect(holdLinks, []);
  return null;
}

/** Stands in front of the whole desktop app until someone signed in. */
export function DesktopBetaGate({ children }: { readonly children: ReactNode }) {
  const { screen } = useBetaSignIn();
  if (!isElectron || screen === "open") return children;
  return (
    <>
      <HeldLinks />
      <div className="drag-region fixed inset-x-0 top-0 h-[var(--workspace-topbar-height)]" />
      {screen === "wait" ? null : <SignInPage canUseCode />}
    </>
  );
}

function DesktopBetaUpdate() {
  const state = useDesktopUpdateState();
  const m = useMessages();
  const [pending, setPending] = useState(false);
  const bridge = window.desktopBridge;
  if (!bridge || !state) return null;
  const action = resolveDesktopUpdateButtonAction(state);
  if (action === "none" && state.status !== "downloading") return null;

  const update = async () => {
    if (pending || action === "none") return;
    setPending(true);
    if (action === "download") await downloadLocalUpdate(bridge, { notifyDownloaded: false });
    else await confirmAndInstallLocalUpdate(bridge, state);
    setPending(false);
  };

  return (
    <div className="mt-4 flex items-center justify-between gap-3">
      <span className="text-sm text-muted-foreground" role="status">
        {getDesktopUpdateButtonTooltip(state, m)}
      </span>
      {action === "none" ? (
        <DesktopUpdateStatusIcon status="downloading" downloadPercent={state.downloadPercent} />
      ) : (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void update()}>
          <DesktopUpdateStatusIcon status={action === "download" ? "available" : "downloaded"} />
          {action === "download" ? <T>Download</T> : <T>Restart to update</T>}
        </Button>
      )}
      <ConfirmDialogHost />
    </div>
  );
}

function SignInPage({
  canUseCode = false,
  children,
}: {
  readonly canUseCode?: boolean;
  readonly children?: ReactNode;
}) {
  const m = useMessages();
  const { step, failure } = useBetaSignIn();
  const [enteringCode, setEnteringCode] = useState(false);
  const [code, setCode] = useState("");
  const codeId = useId();
  const busy = step === "busy" || step === "finishing";
  // A page leaves for the sign-in, so only the app waits for its browser.
  const waiting = canUseCode && step === "browser";
  return (
    <StandalonePage>
      <StandalonePageHeader
        appName={COMMONS_APP_NAME}
        title={m(BETA_COPY.title)}
        description={m(BETA_COPY.intro)}
      />
      {enteringCode ? (
        <form
          className="mt-6 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void betaSignIn.enterCode(code);
          }}
        >
          <label className="text-sm font-medium" htmlFor={codeId}>
            {m(BETA_COPY.code)}
          </label>
          <Input
            id={codeId}
            autoFocus
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            nativeInput
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || code.trim() === ""}>
              {m(BETA_COPY.submitCode)}
            </Button>
            <Button variant="ghost-muted" onClick={() => setEnteringCode(false)}>
              {m(BETA_COPY.back)}
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-6 flex flex-col items-stretch gap-2">
          <Button
            autoFocus
            size="xl"
            variant={waiting ? "outline" : "default"}
            disabled={busy}
            onClick={() => void betaSignIn.signIn()}
          >
            {m(
              step === "finishing"
                ? BETA_COPY.finishing
                : waiting
                  ? BETA_COPY.signInAgain
                  : BETA_COPY.signIn,
            )}
          </Button>
          {children}
        </div>
      )}
      <div aria-live="polite">
        {waiting && !enteringCode ? (
          <p className="mt-4 text-sm text-muted-foreground">{m(BETA_COPY.waiting)}</p>
        ) : null}
        {failure === null ? null : (
          <Alert variant="error" className="mt-4">
            <AlertDescription>{m(failure)}</AlertDescription>
          </Alert>
        )}
      </div>
      {canUseCode && !enteringCode ? (
        <div className="mt-6 border-t border-border/70 pt-4">
          <Button size="xs" variant="ghost-muted" onClick={() => setEnteringCode(true)}>
            {m(BETA_COPY.openCode)}
          </Button>
        </div>
      ) : null}
      {canUseCode ? <DesktopBetaUpdate /> : null}
    </StandalonePage>
  );
}

/** The link that opens this page's address in the app, where there is one. */
function pageAppLink(os: ClientOs) {
  const url = new URL(betaPageHref() || window.location.href);
  const token = getPairingTokenFromUrl(url);
  if (token === null) {
    const destination = parseDestinationPath(url.pathname);
    return destination === null
      ? commonsAppLink(url.origin + COMMONS_LINK_PATH, os)
      : destinationAppLink(destination, os);
  }
  return commonsAppLink(
    isThreadInviteToken(token)
      ? buildThreadInviteUrl(url.origin, token)
      : memberPairingUrl(url.origin, token),
    os,
  );
}

/** Shown in place of a page whose commons wants a beta pass this browser does not have. */
export function PageBetaSignIn() {
  const [os] = useState(readClientOs);
  const [help, setHelp] = useState<"get" | "stuck" | null>(null);
  const appLink = pageAppLink(os);
  // A pass is bound to an https address, so nobody can sign in on another one.
  const canSignIn = window.location.protocol === "https:";
  const app =
    appLink === null ? null : (
      <>
        <Button
          size={canSignIn ? "lg" : "xl"}
          variant={canSignIn ? "outline" : "default"}
          render={<a href={appLink} rel="noreferrer" />}
          onClick={() => whenAppStaysClosed(() => setHelp("stuck"))}
        >
          <T>Open the app</T>
        </Button>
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
              <T>Then open this same link again.</T>
            </GetTheApp>
          )}
        </div>
      </>
    );
  if (canSignIn) return <SignInPage>{app}</SignInPage>;
  return (
    <StandalonePage>
      <StandalonePageHeader
        appName={COMMONS_APP_NAME}
        title={<T>Use the app to sign in</T>}
        description={
          <T>
            Z3 is in private beta, and signing in from a browser needs an address that starts with
            https. This one does not. Open it in the Z3 app, or ask the person who invited you for
            an https address.
          </T>
        }
      />
      <div className="mt-6 flex flex-col items-stretch gap-2">{app}</div>
    </StandalonePage>
  );
}

/** In Settings, only for someone who signed in. */
export function BetaAccountSection() {
  const gt = useGT();
  const m = useMessages();
  const { status } = useBetaSignIn();
  if (status !== "signed-in" && status !== "reviewer") return null;
  const signOut = async () => {
    const question = `${m(BETA_COPY.signOutTitle)}\n${m(isElectron ? BETA_COPY.signOutDetail : BETA_COPY.signOutPageDetail)}`;
    if (!(await requestConfirmDialog(question))) return;
    await betaPass
      .signOut()
      .catch(() => toastManager.add({ type: "error", title: gt`Could not sign out. Try again.` }));
  };
  return (
    <SettingsSection title={m(BETA_COPY.account)}>
      <SettingsRow
        title={m(status === "reviewer" ? BETA_COPY.reviewer : BETA_COPY.signedIn)}
        control={
          <Button size="xs" variant="outline" onClick={() => void signOut()}>
            {m(BETA_COPY.signOut)}
          </Button>
        }
      />
    </SettingsSection>
  );
}

/** Lets an owner whose device was paired with a plain code join again as themselves. */
export function OwnerJoinRow({
  environmentId,
  people,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status } = useBetaSignIn();
  const run = useMultiplayerAction(environmentId);
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const connection = Option.getOrUndefined(usePreparedConnection(environmentId));
  if (connection === undefined || !mayNeedOwnerJoin(status, people)) return null;
  // This page's own session is a cookie, which only its pairing page can replace.
  const isPage = !isElectron && connection.target._tag === "PrimaryConnectionTarget";
  const address = isPage ? window.location.origin : ownerJoinAddress(connection);
  if (address === null)
    return (
      <MultiplayerItemRow
        title={m(BETA_COPY.ownerTitle)}
        description={gt`To join again as you, first connect this device to the commons at its own web address.`}
      />
    );
  const reportFailure = (error: unknown) => {
    const reason = thrownErrorMessage(error, m);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`That did not work`,
        ...(reason === null ? {} : { description: reason }),
      }),
    );
  };
  const join = async () => {
    const link = await run({ type: "device.link", memberId: people.me });
    if (link?.token === undefined) return;
    const pairingUrl = memberPairingUrl(address, link.token);
    if (isPage) {
      window.location.assign(pairingUrl);
      return;
    }
    const result = await connect({ pairingUrl, expectedEnvironmentId: environmentId });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`This device joined as you` });
    } else if (!isAtomCommandInterrupted(result)) {
      reportFailure(squashAtomCommandFailure(result));
    }
  };
  return (
    <MultiplayerItemRow title={m(BETA_COPY.ownerTitle)} description={m(BETA_COPY.ownerDetail)}>
      <Button
        size="xs"
        variant="outline"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void join()
            .catch(reportFailure)
            .finally(() => setBusy(false));
        }}
      >
        {m(BETA_COPY.ownerJoin)}
      </Button>
    </MultiplayerItemRow>
  );
}
