import { useAtomValue } from "@effect/atom-react";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH,
  type Member,
  type MultiplayerAction,
  type MultiplayerPeople,
} from "@t3tools/contracts/multiplayer";
import { part, plural, T, useGT } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { multiplayerEnvironment } from "~/state/threads";
import { ITEM_ROW_CLASSNAME } from "../settings/itemRows";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { MemberAvatar } from "./MemberAvatar";
import { MemberLinkSettings } from "./MemberLinkControls";
import { MultiplayerItemRow } from "./MultiplayerItemRow";
import { sharedPairingUrl } from "./pairingLinks";
import { SetUpSharedMachine } from "./SetUpSharedMachine";
import { SharedEnvironmentNote } from "./SharedEnvironmentNote";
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

/** Who works in this environment, each with their own logins. */
export function PeopleSettings({
  environmentId,
  baseUrl,
  id,
  title,
}: {
  readonly environmentId: EnvironmentId;
  /** Where other browsers open this environment. */
  readonly baseUrl: string;
  readonly id: string;
  readonly title: ReactNode;
}) {
  const gt = useGT();
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(environmentId));
  const run = useMultiplayerAction(environmentId);
  const [link, setLink] = useState<{
    readonly name: string;
    readonly url: string;
    readonly devices: number;
  } | null>(null);
  const [editsName, setEditsName] = useState(false);
  if (people === null || (!people.shared && !people.canManage)) return null;

  const devicesOf = (name: string) =>
    people.members.reduce((sum, member) => sum + (member.name === name ? member.devices : 0), 0);
  const createLink = async (name: string, action: MultiplayerAction) => {
    const result = await run(action);
    if (result?.token === undefined) return false;
    setLink({
      name,
      url: sharedPairingUrl(memberPairingUrl(baseUrl, result.token)),
      devices: devicesOf(name),
    });
    return true;
  };

  const me = people.members.find((member) => member.id === people.me);

  return (
    <SettingsSection
      id={id}
      title={title}
      description={
        people.shared
          ? gt`Everyone here sees every thread. Agents and terminals use the logins of the person they work for.`
          : undefined
      }
    >
      {people.shared ? (
        <>
          {people.problem === null ? null : (
            <MultiplayerItemRow
              title={
                <span className="text-destructive">
                  <T>Nobody's work can start here</T>
                </span>
              }
              description={people.problem}
            />
          )}
          {people.members
            .filter((member) => !member.removed)
            .map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                people={people}
                onEditName={() => setEditsName(!editsName)}
                onLink={() => createLink(member.name, { type: "device.link", memberId: member.id })}
                onRemove={async () => {
                  const confirmed = await requestConfirmDialog(
                    gt`Remove ${{ name: member.name }}?\nTheir devices are signed out and their agents stop. Their messages stay.`,
                    { variant: "destructive" },
                  );
                  if (!confirmed) return;
                  setLink(null);
                  await run({ type: "member.remove", memberId: member.id });
                }}
              />
            ))}
          {/* It works once, so it goes when that person has one more device. */}
          {link === null || devicesOf(link.name) > link.devices ? null : (
            <LinkRow key={link.url} name={link.name} url={link.url} />
          )}
          {editsName && people.canManage && me !== undefined ? (
            <NameForm
              label={gt`Your name`}
              initial={me.name}
              submit={gt({ context: "verb, save a form" })`Save`}
              onSubmit={async (name) => {
                const saved = (await run({ type: "name.set", name })) !== null;
                if (saved) setEditsName(false);
                return saved;
              }}
            />
          ) : null}
          {people.canManage ? (
            <NameForm
              label={gt`Name`}
              submit={gt`Add person`}
              onSubmit={(name) => createLink(name, { type: "member.add", name })}
            >
              <SharedEnvironmentNote />
            </NameForm>
          ) : null}
          <InstructionsRow
            key={people.instructions}
            instructions={people.instructions}
            canEdit={people.canManage}
            run={run}
          />
          {me === undefined ? null : (
            <MemberLinkSettings environmentId={environmentId} memberName={me.name} />
          )}
        </>
      ) : (
        <SetUpSharedMachine />
      )}
    </SettingsSection>
  );
}

/** A link that is a credential, shown to this person only. */
function LinkRow({ name, url }: { readonly name: string; readonly url: string }) {
  const gt = useGT();
  const label = gt`Link for ${{ name }}`;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <MultiplayerItemRow
      title={label}
      description={<T>It pairs one device, once. Send it to that person only.</T>}
    >
      <Input
        readOnly
        size="sm"
        font="mono"
        aria-label={label}
        value={url}
        onFocus={(event) => event.currentTarget.select()}
      />
      <Button size="xs" variant="outline" onClick={() => copyToClipboard(url)}>
        {isCopied ? gt`Copied` : gt({ context: "verb, copy a link" })`Copy`}
      </Button>
    </MultiplayerItemRow>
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
  const [text, setText] = useState(instructions);
  const [busy, during] = useBusy();
  if (!canEdit && instructions === "") return null;
  const description = canEdit
    ? gt`Every agent here gets this text with its work. It guides agents and does not restrict them.`
    : gt`Every agent here gets this text with its work. The owner writes it.`;
  return (
    <div className={`${ITEM_ROW_CLASSNAME} flex flex-col gap-3`}>
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">
          <T>Instructions for agents here</T>
        </h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {canEdit ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void during(() => run({ type: "instructions.set", text }));
          }}
        >
          <Textarea
            size="sm"
            rows={4}
            aria-label={gt`Instructions for agents here`}
            maxLength={ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH}
            placeholder={gt`For example: ask before changing the database schema.`}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || text.trim() === instructions}>
              {gt({ context: "verb, save a form" })`Save`}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{instructions}</p>
      )}
    </div>
  );
}

function MemberRow({
  member,
  people,
  onEditName,
  onLink,
  onRemove,
}: {
  readonly member: Member;
  readonly people: MultiplayerPeople;
  readonly onEditName: () => void;
  readonly onLink: () => Promise<unknown>;
  readonly onRemove: () => Promise<unknown>;
}) {
  const gt = useGT();
  const [busy, during] = useBusy();
  const isMe = member.id === people.me;
  const isNew = member.devices === 0;
  const devices = gt`${plural(
    { count: member.devices },
    {
      one: part`${{ count: member.devices }} device`,
      other: part`${{ count: member.devices }} devices`,
    },
  )}`;
  return (
    <MultiplayerItemRow
      title={
        <>
          <MemberAvatar member={member} />
          <span className="truncate">{member.name}</span>
          {isMe ? (
            <span className="font-normal text-muted-foreground">
              {gt({ context: "marks yourself in a list of people" })`You`}
            </span>
          ) : null}
        </>
      }
      description={isNew ? <T>Not connected yet</T> : devices}
    >
      {people.canManage && isMe ? (
        <Button size="xs" variant="ghost-muted" onClick={onEditName}>
          <T>Change name</T>
        </Button>
      ) : null}
      {isMe || people.canManage ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void during(onLink)}>
          {isNew ? <T>New link</T> : <T>Link a device</T>}
        </Button>
      ) : null}
      {people.canManage && !isMe ? (
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={busy}
          onClick={() => void during(onRemove)}
        >
          {gt({ context: "verb, remove a person" })`Remove`}
        </Button>
      ) : null}
    </MultiplayerItemRow>
  );
}

function NameForm({
  label,
  initial = "",
  submit,
  onSubmit,
  children,
}: {
  readonly label: string;
  readonly initial?: string;
  readonly submit: string;
  readonly onSubmit: (name: string) => Promise<boolean>;
  readonly children?: ReactNode;
}) {
  const id = useId();
  const [busy, during] = useBusy();
  const [name, setName] = useState(initial);
  return (
    <form
      className={`${ITEM_ROW_CLASSNAME} flex flex-col gap-3`}
      onSubmit={(event) => {
        event.preventDefault();
        void during(async () => {
          if (await onSubmit(name.trim())) setName("");
        });
      }}
    >
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          size="sm"
          autoComplete="off"
          maxLength={40}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <Button
          type="submit"
          size="sm"
          disabled={busy || name.trim() === "" || name.trim() === initial}
        >
          {submit}
        </Button>
      </div>
      {children}
    </form>
  );
}
