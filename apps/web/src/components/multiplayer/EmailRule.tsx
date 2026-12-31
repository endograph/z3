/** A commons that asks everyone for a confirmed email: its owner's setting, and confirming it. */
import {
  CONFIRM_EMAIL,
  confirmByText,
  EMAIL_NOT_CONFIRMED,
  EMAIL_REFUSED,
  EMAIL_REQUIRED,
  EMAIL_RULE_COPY,
  emailRuleQuestion,
  unconfirmedText,
} from "@t3tools/client-runtime/email-rule";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  SIGN_IN_AGAIN,
  SIGN_IN_FAILURES,
  signInFailure,
} from "@t3tools/client-runtime/own-sign-in";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useState } from "react";

import {
  browserConfirmEmail,
  browserEnroll,
  finishBrowserConfirm,
  isConfirmingEmail,
  SIGN_IN_ONLY,
} from "../../cloud/memberDevice";
import { requestConfirmDialog } from "../../confirmDialog";
import { confirmEnvironmentEmail, signInAgain } from "../../connection/onboarding";
import { isElectron } from "../../env";
import { fetchSessionState } from "../../environments/primary";
import { holdSignInPage } from "../../signInDestination";
import { useEnvironment, usePrimaryEnvironment } from "../../state/environments";
import { multiplayerEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { MultiplayerItemRow } from "./MultiplayerItemRow";
import { useMultiplayerAction } from "./useMultiplayerAction";
import { COMMONS_APP_NAME } from "./z3App";

const NOBODY = Atom.make((): MultiplayerPeople | null => null);

/** What each reason to be kept out asks of the person, on the environment's own page and elsewhere. */
const ADMISSIONS = {
  email: {
    label: CONFIRM_EMAIL,
    failure: EMAIL_NOT_CONFIRMED,
    command: confirmEnvironmentEmail,
    onPage: () => browserConfirmEmail(),
  },
  signIn: {
    label: SIGN_IN_AGAIN,
    failure: SIGN_IN_FAILURES.invalid,
    command: signInAgain,
    onPage: () => {
      holdSignInPage(window.location.pathname);
      return browserEnroll(SIGN_IN_ONLY, undefined);
    },
  },
};

/** Has this person do it in the browser, and lets this app in again after it. */
function useAdmission(environmentId: EnvironmentId, kind: keyof typeof ADMISSIONS) {
  const m = useMessages();
  const { label, failure, command, onPage } = ADMISSIONS[kind];
  const isPage =
    useEnvironment(environmentId)?.entry.target._tag === "PrimaryConnectionTarget" && !isElectron;
  const confirm = useAtomCommand(command, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (isPage) {
      await onPage();
      return;
    }
    const result = await confirm(environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      throw squashAtomCommandFailure(result);
  };
  return {
    busy,
    label: m(label),
    start: () => {
      setBusy(true);
      void run()
        .catch((error: unknown) => {
          const refusal = signInFailure(error);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: m(label),
              description:
                refusal === null ? (thrownErrorMessage(error, m) ?? m(failure)) : m(refusal),
            }),
          );
        })
        .finally(() => setBusy(false));
    },
  };
}

interface AdmissionButtonProps {
  readonly environmentId: EnvironmentId;
  readonly variant?: "outline" | "ghost";
}

function AdmissionButton({
  environmentId,
  variant = "outline",
  kind,
}: AdmissionButtonProps & { readonly kind: keyof typeof ADMISSIONS }) {
  const { busy, label, start } = useAdmission(environmentId, kind);
  return (
    <Button size="xs" variant={variant} disabled={busy} onClick={start}>
      {label}
    </Button>
  );
}

export const ConfirmEmailButton = (props: AdmissionButtonProps) => (
  <AdmissionButton {...props} kind="email" />
);

/** When this person loses access unless they confirm their email. */
export const useConfirmEmailBy = (environmentId: EnvironmentId | null) =>
  useAtomValue(
    environmentId === null ? NOBODY : multiplayerEnvironment.peopleAtom(environmentId),
    (people) => people?.emailRule?.confirmBy,
  );

/** What lets this person in again, while the commons keeps them out for an email or a sign-in. */
export function HeldButton(props: AdmissionButtonProps) {
  const connection = useEnvironment(props.environmentId)?.connection;
  const kind = connection?.signInRequired
    ? "signIn"
    : connection?.emailRequired
      ? "email"
      : undefined;
  return kind === undefined ? null : <AdmissionButton key={kind} {...props} kind={kind} />;
}

/** The owner's setting, and what someone else has to do because of it. */
export function EmailRuleRows({
  environmentId,
  people,
  canCheckEmails,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly canCheckEmails: boolean;
}) {
  const m = useMessages();
  const run = useMultiplayerAction(environmentId);
  const id = useId();
  const [busy, setBusy] = useState(false);
  const rule = people.emailRule;
  if (rule === undefined) return null;
  if (!people.canManage) {
    return rule.confirmBy === undefined ? null : (
      <MultiplayerItemRow title={m(CONFIRM_EMAIL)} description={confirmByText(rule.confirmBy, m)}>
        <ConfirmEmailButton environmentId={environmentId} />
      </MultiplayerItemRow>
    );
  }
  if (!canCheckEmails && !rule.required) return null;
  const change = async () => {
    const question = emailRuleQuestion(rule, m);
    if (
      question !== null &&
      !(await requestConfirmDialog(question.detail, {
        title: question.title,
        confirmLabel: question.confirm,
      }))
    )
      return;
    setBusy(true);
    await run({ type: "email.require", required: !rule.required });
    setBusy(false);
  };
  return (
    <>
      <MultiplayerItemRow
        title={<span id={id}>{m(EMAIL_RULE_COPY.title)}</span>}
        description={m(EMAIL_RULE_COPY.detail)}
      >
        <Switch
          aria-labelledby={id}
          checked={rule.required}
          disabled={busy}
          onCheckedChange={() => void change()}
        />
      </MultiplayerItemRow>
      {rule.required
        ? rule.unconfirmed?.map((person) => (
            <MultiplayerItemRow
              key={person.id}
              title={person.name}
              description={unconfirmedText(person, m)}
            />
          ))
        : null}
    </>
  );
}

/** Stands in front of a commons's own page while it asks this person to confirm their email. */
export function ConfirmEmailPage() {
  const gt = useGT();
  const m = useMessages();
  const [finishing, setFinishing] = useState(isConfirmingEmail);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- goes on with the confirmation that a page load brought back, which no event here starts
  useEffect(() => {
    finishBrowserConfirm()?.catch(() => {
      setFinishing(false);
      setFailure(m(EMAIL_NOT_CONFIRMED));
    });
  }, [m]);

  const confirm = () => {
    if (!window.isSecureContext) {
      setFailure(
        gt`Signing in only works on an https address. Ask for a link that starts with it.`,
      );
      return;
    }
    setBusy(true);
    setFailure(null);
    void browserConfirmEmail().then(
      (left) => setBusy(left),
      () => {
        setBusy(false);
        setFailure(m(EMAIL_NOT_CONFIRMED));
      },
    );
  };

  if (finishing) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          appName={COMMONS_APP_NAME}
          title={<T>Your email is confirmed</T>}
          description={<T>Opening the commons…</T>}
        />
      </StandalonePage>
    );
  }
  return (
    <StandalonePage>
      <StandalonePageHeader
        appName={COMMONS_APP_NAME}
        title={m(CONFIRM_EMAIL)}
        description={m(EMAIL_REQUIRED)}
      />
      <div className="mt-6 flex flex-col items-stretch gap-3">
        <Button size="xl" disabled={busy} onClick={confirm}>
          {m(CONFIRM_EMAIL)}
        </Button>
        {failure === null ? null : (
          <Alert variant="error">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
        <p className="text-xs text-muted-foreground">{m(EMAIL_REFUSED)}</p>
      </div>
    </StandalonePage>
  );
}

/**
 * A page cannot see why its socket was refused, so it asks once the connection is gone. Loading it
 * again then shows `ConfirmEmailPage`.
 */
export function PageEmailWatch() {
  const phase = usePrimaryEnvironment()?.connection.phase;
  const isGone = phase === "reconnecting" || phase === "error";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server why it ended the connection
  useEffect(() => {
    if (!isGone) return;
    void fetchSessionState().then(
      ({ emailConfirmationRequired }) => {
        if (emailConfirmationRequired) window.location.reload();
      },
      () => {},
    );
  }, [isGone]);
  return null;
}
