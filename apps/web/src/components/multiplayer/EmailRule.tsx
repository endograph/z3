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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useState } from "react";

import {
  browserConfirmEmail,
  finishBrowserConfirm,
  isConfirmingEmail,
} from "../../cloud/memberDevice";
import { requestConfirmDialog } from "../../confirmDialog";
import { confirmEnvironmentEmail } from "../../connection/onboarding";
import { isElectron } from "../../env";
import { fetchSessionState } from "../../environments/primary";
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

/** Has this person confirm their email in the browser, and lets this app in again after it. */
function useConfirmEmail(environmentId: EnvironmentId) {
  const m = useMessages();
  const isPage =
    useEnvironment(environmentId)?.entry.target._tag === "PrimaryConnectionTarget" && !isElectron;
  const confirm = useAtomCommand(confirmEnvironmentEmail, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (isPage) {
      await browserConfirmEmail();
      return;
    }
    const result = await confirm(environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      throw squashAtomCommandFailure(result);
  };
  return {
    busy,
    confirm: () => {
      setBusy(true);
      void run()
        .catch((error: unknown) =>
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: m(CONFIRM_EMAIL),
              description: thrownErrorMessage(error, m) ?? m(EMAIL_NOT_CONFIRMED),
            }),
          ),
        )
        .finally(() => setBusy(false));
    },
  };
}

export function ConfirmEmailButton({
  environmentId,
  variant = "outline",
}: {
  readonly environmentId: EnvironmentId;
  readonly variant?: "outline" | "ghost";
}) {
  const m = useMessages();
  const { busy, confirm } = useConfirmEmail(environmentId);
  return (
    <Button size="xs" variant={variant} disabled={busy} onClick={confirm}>
      {m(CONFIRM_EMAIL)}
    </Button>
  );
}

/** When this person loses access unless they confirm their email. */
export const useConfirmEmailBy = (environmentId: EnvironmentId | null) =>
  useAtomValue(
    environmentId === null ? NOBODY : multiplayerEnvironment.peopleAtom(environmentId),
    (people) => people?.emailRule?.confirmBy,
  );

/** Only while the commons keeps this person out for it. */
export function HeldEmailButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return useEnvironment(environmentId)?.connection.emailRequired === true ? (
    <ConfirmEmailButton environmentId={environmentId} />
  ) : null;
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
