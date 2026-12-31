import { EMAIL_NEEDS_ADDRESS } from "@t3tools/client-runtime/commons-share";
import { COMMONS_LINK_NOTE } from "@t3tools/client-runtime/member-join";
import {
  commonsAppDescription,
  disconnectAppWarning,
  memberLinkDescription,
  deviceSignOutWarning,
  deviceActivity,
  unlinkWarning,
} from "@t3tools/client-runtime/member-people";
import { SIGNED_OUT_DEVICE } from "@t3tools/client-runtime/own-sign-in";
import { useAtomValue } from "@effect/atom-react";
import { memberDevice } from "../../cloud/memberDevice";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH,
  ENVIRONMENT_PURPOSE_MAX_LENGTH,
} from "@t3tools/contracts/multiplayer";
import { T, useMessages, useGT } from "gt-react";
import { UserPlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useMemberLinkSource, useMemberLinkStanding } from "~/state/memberLinks";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useOwnSignIn } from "~/state/multiplayer";
import { multiplayerEnvironment } from "~/state/threads";
import { ITEM_ROW_CLASSNAME } from "../settings/itemRows";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { OwnerJoinRow } from "./BetaGate";
import { EmailRuleRows } from "./EmailRule";
import { CommonsPeople } from "./CommonsPeople";
import { shareCommonsDialog } from "./shareCommonsDialogState";
import { MemberLinkSettings } from "./MemberLinkControls";
import { MultiplayerItemRow } from "./MultiplayerItemRow";
import { SetUpSharedMachine } from "./SetUpSharedMachine";
import { useMultiplayerAction } from "./useMultiplayerAction";

type Run = ReturnType<typeof useMultiplayerAction>;

/** Keeps a button off until the server answered. */
function useBusy() {
  const [busy, setBusy] = useState(false);
  return [
    busy,
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      await action();
      setBusy(false);
    },
  ] as const;
}

/** Who works in this environment. */
export function PeopleSettings({
  environmentId,
  id,
  title,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly title: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(environmentId));
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const ownSignIn = useOwnSignIn(environmentId);
  const localSource = useMemberLinkSource(environmentId);
  const localLink = useMemberLinkStanding(environmentId, people?.shared ? localSource : null);
  const run = useMultiplayerAction(environmentId);
  const [error, setError] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  if (people === null || (!people.shared && !people.canManage)) return null;

  const me = people.members.find((member) => member.id === people.me);
  return (
    <SettingsSection
      id={id}
      title={title}
      description={
        people.shared
          ? gt`Everyone here sees every thread. Each person signs in to their own coding agents. GitHub, Git and all other logins are shared.`
          : undefined
      }
      headerAction={
        people.shared ? (
          <Button size="xs" onClick={() => shareCommonsDialog.open(environmentId)}>
            <UserPlusIcon aria-hidden />
            {gt({ context: "verb, lets people into a commons" })`Share`}
          </Button>
        ) : null
      }
    >
      {access?.emailOriginMissing && (
        <p role="alert" className="text-xs text-destructive">
          {m(EMAIL_NEEDS_ADDRESS)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          <T>Could not load your public key.</T>
        </p>
      )}
      {people.shared ? (
        <>
          <p className="text-xs text-muted-foreground">{m(COMMONS_LINK_NOTE)}</p>
          <div className={ITEM_ROW_CLASSNAME}>
            <CommonsPeople environmentId={environmentId} people={people} />
          </div>
          {people.apps.map((app) => (
            <MultiplayerItemRow
              key={app.sessionId}
              title={app.name}
              description={commonsAppDescription(app, m)}
            >
              {people.canManage ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={async () => {
                    if (
                      await requestConfirmDialog(gt`Disconnect ${{ app: app.name }}?`, {
                        details: m(disconnectAppWarning),
                        variant: "destructive",
                      })
                    )
                      await run({ type: "app.disconnect", sessionId: app.sessionId });
                  }}
                >{gt`Disconnect`}</Button>
              ) : null}
            </MultiplayerItemRow>
          ))}
          <EmailRuleRows
            environmentId={environmentId}
            people={people}
            canCheckEmails={access?.canInvite === true}
          />
          {people.purpose === undefined ? null : (
            <PurposeRow
              key={`purpose:${people.purpose}`}
              purpose={people.purpose}
              canEdit={people.canManage}
              run={run}
            />
          )}
          <InstructionsRow
            key={`instructions:${people.instructions}`}
            instructions={people.instructions}
            canEdit={people.canManage}
            run={run}
          />
          {me === undefined ? null : (
            <MemberLinkSettings environmentId={environmentId} memberName={me.name} />
          )}
          {people.devices?.length ? (
            <h3 className="text-sm font-medium">{gt`Your devices`}</h3>
          ) : null}
          {people.devices?.map((device) => (
            <MultiplayerItemRow
              key={device.sessionId}
              title={device.label}
              description={deviceActivity(device, m)}
            >
              {!device.current ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={async () => {
                    if (
                      await requestConfirmDialog(gt`Sign out ${{ device: device.label }}?`, {
                        variant: "destructive",
                        details: m(ownSignIn ? SIGNED_OUT_DEVICE : deviceSignOutWarning),
                      })
                    )
                      await run({ type: "device.revoke", sessionId: device.sessionId });
                  }}
                >{gt`Sign out`}</Button>
              ) : null}
            </MultiplayerItemRow>
          ))}
          {people.links.map((machine) =>
            machine.enrollDevices === undefined ||
            (localLink.kind === "linked" &&
              localLink.link.sessionId === machine.sessionId) ? null : (
              <MultiplayerItemRow
                key={machine.sessionId}
                title={machine.label}
                description={memberLinkDescription(machine, m, ownSignIn)}
              >
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={async () => {
                    if (
                      await requestConfirmDialog(gt`Unlink ${{ source: machine.label }}?`, {
                        ...(ownSignIn ? {} : { details: m(unlinkWarning) }),
                        variant: "destructive",
                      })
                    )
                      await run({ type: "link.revoke", sessionId: machine.sessionId });
                  }}
                >{gt`Unlink`}</Button>
              </MultiplayerItemRow>
            ),
          )}
          <OwnerJoinRow environmentId={environmentId} people={people} />
          {ownSignIn ? null : (
            <div className="pt-1">
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() =>
                  void memberDevice()
                    .identity()
                    .then((key) => copyToClipboard(key.id))
                    .catch(() => setError(true))
                }
              >
                {isCopied ? gt`Copied` : gt`Copy my public key`}
              </Button>
            </div>
          )}
        </>
      ) : (
        <SetUpSharedMachine />
      )}
    </SettingsSection>
  );
}

function PurposeRow({
  purpose,
  canEdit,
  run,
}: {
  readonly purpose: string;
  readonly canEdit: boolean;
  readonly run: Run;
}) {
  const gt = useGT();
  return (
    <CommonsTextRow
      title={gt({ context: "noun, what a shared environment is for" })`Purpose`}
      description={
        canEdit
          ? gt`What this commons is for, who it is for, and what does and does not belong here. Everyone here can read it, and their agents use it to choose where work belongs.`
          : gt`What this commons is for. The owner writes it.`
      }
      placeholder={gt`For example: work on our web shop, for the whole team. No customer data.`}
      maxLength={ENVIRONMENT_PURPOSE_MAX_LENGTH}
      saved={purpose}
      canEdit={canEdit}
      onSave={(text) => run({ type: "purpose.set", text })}
    />
  );
}

function InstructionsRow({
  instructions,
  canEdit,
  run,
}: {
  readonly instructions: string;
  readonly canEdit: boolean;
  readonly run: Run;
}) {
  const gt = useGT();
  return (
    <CommonsTextRow
      title={gt`Instructions for agents here`}
      description={
        canEdit
          ? gt`This text is injected into every agent session in this commons, just like an ${{ file: "AGENTS.md" }} file. It guides agents and does not restrict them.`
          : gt`This text is injected into every agent session in this commons, just like an ${{ file: "AGENTS.md" }} file. The owner writes it.`
      }
      placeholder={gt`For example: ask before changing the database schema.`}
      maxLength={ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH}
      saved={instructions}
      canEdit={canEdit}
      onSave={(text) => run({ type: "instructions.set", text })}
    />
  );
}

/** A text of the commons that its owner writes and everyone reads. Members see no empty one. */
function CommonsTextRow({
  title,
  description,
  placeholder,
  maxLength,
  saved,
  canEdit,
  onSave,
}: {
  readonly title: string;
  readonly description: string;
  readonly placeholder: string;
  readonly maxLength: number;
  readonly saved: string;
  readonly canEdit: boolean;
  readonly onSave: (text: string) => Promise<unknown>;
}) {
  const gt = useGT();
  const [text, setText] = useState(saved);
  const [busy, during] = useBusy();
  if (!canEdit && saved === "") return null;
  return (
    <div className={`${ITEM_ROW_CLASSNAME} flex flex-col gap-3`}>
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {canEdit ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void during(() => onSave(text));
          }}
        >
          <Textarea
            size="sm"
            rows={4}
            aria-label={title}
            maxLength={maxLength}
            placeholder={placeholder}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || text.trim() === saved}>
              {gt({ context: "verb, save a form" })`Save`}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{saved}</p>
      )}
    </div>
  );
}
