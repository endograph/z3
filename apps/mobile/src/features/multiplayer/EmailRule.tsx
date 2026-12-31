/** A commons that asks everyone for a confirmed email: its owner's setting, and confirming it. */
import { useAtomValue } from "@effect/atom-react";
import {
  CONFIRM_EMAIL,
  confirmByText,
  EMAIL_NOT_CONFIRMED,
  EMAIL_RULE_COPY,
  emailRuleQuestion,
  unconfirmedText,
} from "@t3tools/client-runtime/email-rule";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import { SIGN_IN_AGAIN, SIGN_IN_FAILURES } from "@t3tools/client-runtime/own-sign-in";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { confirmEnvironmentEmail, signInAgain } from "../../connection/onboarding";
import type { MessageResolver } from "../../i18n/messages";
import { multiplayerEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useMultiplayer, useMultiplayerAction } from "./useMultiplayer";

/** What each reason to be kept out of a commons asks of this person, in their browser. */
const ADMISSIONS = {
  email: {
    label: CONFIRM_EMAIL,
    failure: EMAIL_NOT_CONFIRMED,
    command: confirmEnvironmentEmail,
  },
  signIn: { label: SIGN_IN_AGAIN, failure: SIGN_IN_FAILURES.invalid, command: signInAgain },
};

type Held = Pick<EnvironmentConnectionPresentation, "emailRequired" | "signInRequired">;
const admissionFor = (connection: Held) =>
  connection.signInRequired ? "signIn" : connection.emailRequired ? "email" : null;

/** The button that lets this person in again, or null where a plain retry may help. */
export function admissionLabel(connection: Held, m: MessageResolver): string | null {
  const kind = admissionFor(connection);
  return kind === null ? null : m(ADMISSIONS[kind].label);
}

function useAdmission(kind: keyof typeof ADMISSIONS) {
  const m = useMessages();
  const { label, failure, command } = ADMISSIONS[kind];
  const run = useAtomCommand(command, { reportFailure: false });
  return async (environmentId: EnvironmentId) => {
    const result = await run(environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      Dialog.alert(
        m(label),
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(failure),
      );
  };
}

/** Has this person confirm their email in the browser, and lets this app in again after it. */
export const useConfirmEmail = () => useAdmission("email");

/** Lets this person in again where the commons keeps them out. Undefined where it does not. */
export function useAdmit() {
  const confirmEmail = useAdmission("email");
  const signIn = useAdmission("signIn");
  return (environmentId: EnvironmentId, connection: Held) => {
    const kind = admissionFor(connection);
    return kind === null
      ? undefined
      : kind === "email"
        ? confirmEmail(environmentId)
        : signIn(environmentId);
  };
}

/** What a thread shows this person until they confirm their email. Null once nothing is due. */
export function useConfirmEmailNotice(environmentId: EnvironmentId) {
  const m = useMessages();
  const confirm = useConfirmEmail();
  const confirmBy = useMultiplayer(environmentId)?.people.emailRule?.confirmBy;
  return confirmBy === undefined
    ? null
    : {
        label: m(CONFIRM_EMAIL),
        onPress: () =>
          void Dialog.confirm({
            title: m(CONFIRM_EMAIL),
            message: confirmByText(confirmBy, m),
            confirmText: m(CONFIRM_EMAIL),
            onConfirm: () => void confirm(environmentId),
          }),
      };
}

/** The owner's setting, and what someone else has to do because of it. */
export function EmailRuleSection({
  environmentId,
  people,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly connected: boolean;
}) {
  const m = useMessages();
  const run = useMultiplayerAction(environmentId);
  const confirm = useConfirmEmail();
  const canCheckEmails =
    useAtomValue(multiplayerEnvironment.accessAtom(environmentId))?.canInvite === true;
  const [busy, setBusy] = useState(false);
  const rule = people.emailRule;
  if (rule === undefined) return null;
  const during = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };
  if (!people.canManage) {
    return rule.confirmBy === undefined ? null : (
      <SettingsSection footer={confirmByText(rule.confirmBy, m)}>
        <ListActionRow
          icon="checkmark.shield"
          label={m(CONFIRM_EMAIL)}
          loading={busy}
          disabled={!connected}
          onPress={() => void during(() => confirm(environmentId))}
        />
      </SettingsSection>
    );
  }
  if (!canCheckEmails && !rule.required) return null;
  const change = () => {
    const question = emailRuleQuestion(rule, m);
    const save = () => void during(() => run({ type: "email.require", required: !rule.required }));
    if (question === null) return save();
    void Dialog.confirm({
      title: question.title,
      message: question.detail,
      confirmText: question.confirm,
      onConfirm: save,
    });
  };
  return (
    <SettingsSection footer={m(EMAIL_RULE_COPY.detail)}>
      <ListToggleRow
        icon="checkmark.shield"
        label={m(EMAIL_RULE_COPY.title)}
        value={rule.required}
        disabled={busy || !connected}
        onValueChange={change}
      />
      {rule.required
        ? rule.unconfirmed?.map((person) => (
            <ListRowLayout
              key={person.id}
              label={person.name}
              description={unconfirmedText(person, m)}
            />
          ))
        : null}
    </SettingsSection>
  );
}
