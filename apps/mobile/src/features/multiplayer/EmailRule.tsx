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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { confirmEnvironmentEmail } from "../../connection/onboarding";
import { multiplayerEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useMultiplayer, useMultiplayerAction } from "./useMultiplayer";

/** Has this person confirm their email in the browser, and lets this app in again after it. */
export function useConfirmEmail() {
  const m = useMessages();
  const confirm = useAtomCommand(confirmEnvironmentEmail, { reportFailure: false });
  return async (environmentId: EnvironmentId) => {
    const result = await confirm(environmentId);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      Dialog.alert(
        m(CONFIRM_EMAIL),
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(EMAIL_NOT_CONFIRMED),
      );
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
