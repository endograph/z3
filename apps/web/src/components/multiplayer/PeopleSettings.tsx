import { COMMONS_LINK_NOTE } from "@t3tools/client-runtime/member-join";
import {
  commonsAppDescription,
  disconnectAppWarning,
  memberLinkDescription,
  deviceSignOutWarning,
  deviceActivity,
  unlinkWarning,
} from "@t3tools/client-runtime/member-people";
import { useAtomValue } from "@effect/atom-react";
import { memberInvitation } from "@t3tools/client-runtime/member-enrollment";
import { memberDevice } from "../../cloud/memberDevice";
import { Checkbox } from "../ui/checkbox";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import {
  invitationNeedsLink,
  isMemberLinkUsed,
  isSignInLink,
  listedMembers,
  memberActions,
  newMemberLink,
  type NewMemberLink,
} from "@t3tools/client-runtime/member-people";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH,
  ENVIRONMENT_PURPOSE_MAX_LENGTH,
  type Member,
  type MultiplayerAction,
  type MultiplayerPeople,
} from "@t3tools/contracts/multiplayer";
import { part, plural, T, useMessages, useGT } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useMemberLinkSource, useMemberLinkStanding } from "~/state/memberLinks";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { multiplayerEnvironment } from "~/state/threads";
import { ITEM_ROW_CLASSNAME } from "../settings/itemRows";
import { SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { OwnerJoinRow } from "./BetaGate";
import { MemberAvatar } from "./MemberAvatar";
import { MemberLinkDialog } from "./MemberLinkCode";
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

/** Who works in this environment. */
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
  const m = useMessages();
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(environmentId));
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const localSource = useMemberLinkSource(environmentId);
  const localLink = useMemberLinkStanding(environmentId, people?.shared ? localSource : null);
  const canInviteByEmail = access?.canInvite === true;
  const run = useMultiplayerAction(environmentId);
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const [inviteMode, setInviteMode] = useState<"email" | "link" | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [email, setEmail] = useState("");
  const [keys, setKeys] = useState("");
  const [secret, setSecret] = useState(false);
  const [error, setError] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [editsName, setEditsName] = useState(false);
  if (people === null || (!people.shared && !people.canManage)) return null;

  const activeMode = inviteMode ?? (canInviteByEmail ? "email" : "link");
  const createLink = async (name: string, action: MultiplayerAction) => {
    const result = await run(action);
    const created = result && newMemberLink(people, name, action, result);
    if (!created) return false;
    setLink(created);
    return true;
  };

  const me = people.members.find((member) => member.id === people.me);
  const effectiveEmail = activeMode === "email" ? email : "";
  const needsOneTimeLink = invitationNeedsLink(effectiveEmail, keys);

  return (
    <SettingsSection
      id={id}
      title={title}
      description={
        people.shared
          ? gt`Everyone here sees every thread. Each person signs in to their own coding agents. GitHub, Git and all other logins are shared.`
          : undefined
      }
    >
      {access?.emailOriginMissing && (
        <p
          role="alert"
          className="text-xs text-destructive"
        >{gt`Set T3CODE_EMAIL_ORIGINS on the server to enable email sign-in.`}</p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          <T>Check your email address and public keys.</T>
        </p>
      )}
      {people.shared ? (
        <>
          <p className="text-xs text-muted-foreground">{m(COMMONS_LINK_NOTE)}</p>
          {listedMembers(people).map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              people={people}
              onEditName={() => setEditsName(!editsName)}
              onLink={() => createLink(member.name, { type: "device.link", memberId: member.id })}
              onRemoveKey={async (keyId) => {
                if (
                  await requestConfirmDialog(gt`Remove this key and sign out its devices?`, {
                    variant: "destructive",
                  })
                )
                  await run({ type: "member.key.remove", memberId: member.id, keyId });
              }}
              onRemove={async () => {
                const confirmed = await requestConfirmDialog(
                  gt`Remove ${{ name: member.name }}?\nTheir devices are signed out, their agents stop, and their coding agent accounts are signed out here. Their messages stay, and so do other logins they added.`,
                  { variant: "destructive" },
                );
                if (!confirmed) return;
                setLink(null);
                await run({ type: "member.remove", memberId: member.id });
              }}
            />
          ))}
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
          {link === null || isMemberLinkUsed(people, link) ? null : (
            <LinkRow
              key={link.token}
              link={link}
              url={sharedPairingUrl(memberPairingUrl(baseUrl, link.token))}
              mine={link.name === me?.name}
            />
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
              onSubmit={async (name) => {
                const action =
                  activeMode === "email" && !effectiveEmail.trim()
                    ? null
                    : memberInvitation(name, effectiveEmail, keys, secret || needsOneTimeLink);
                setError(!action);
                if (!action || !(await createLink(name, action))) return false;
                setEmail("");
                setKeys("");
                setSecret(false);
                setShowAdvanced(false);
                return true;
              }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant={activeMode === "link" ? "secondary" : "ghost-muted"}
                  onClick={() => setInviteMode("link")}
                >
                  <T>Invite link</T>
                </Button>
                {canInviteByEmail ? (
                  <Button
                    type="button"
                    size="xs"
                    variant={activeMode === "email" ? "secondary" : "ghost-muted"}
                    onClick={() => setInviteMode("email")}
                  >
                    <T>Email</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  aria-expanded={showAdvanced}
                  onClick={() => setShowAdvanced((open) => !open)}
                >
                  {showAdvanced ? <T>Less options</T> : <T>More options</T>}
                </Button>
              </div>
              {activeMode === "email" ? (
                <Label>
                  <T>Email</T>
                  <Input
                    size="sm"
                    type="email"
                    placeholder={gt`name@example.com`}
                    value={email}
                    onChange={(event) => setEmail(event.currentTarget.value)}
                  />
                </Label>
              ) : null}
              {showAdvanced ? (
                <div className="flex flex-col gap-3 border-t border-border/60 pt-3">
                  <Label>
                    <T>Allowed public keys, separated by commas</T>
                    <Input
                      size="sm"
                      value={keys}
                      onChange={(event) => setKeys(event.currentTarget.value)}
                    />
                  </Label>
                  {!needsOneTimeLink ? (
                    <Label>
                      <Checkbox checked={secret} onCheckedChange={setSecret} />
                      <T>Also require a one-time invite link</T>
                    </Label>
                  ) : null}
                </div>
              ) : null}
              <SharedEnvironmentNote />
            </NameForm>
          ) : null}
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
                        details: m(deviceSignOutWarning),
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
                description={memberLinkDescription(machine, m)}
              >
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={async () => {
                    if (
                      await requestConfirmDialog(gt`Unlink ${{ source: machine.label }}?`, {
                        details: m(unlinkWarning),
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
        </>
      ) : (
        <SetUpSharedMachine />
      )}
    </SettingsSection>
  );
}

function LinkRow({
  link,
  url,
  mine,
}: {
  readonly link: NewMemberLink;
  readonly url: string;
  readonly mine: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);
  const label = gt`Link for ${{ name: link.name }}`;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <MultiplayerItemRow
      title={label}
      description={
        isSignInLink(link.token) ? (
          <T>Sign in with the invited email or public key.</T>
        ) : (
          <T>It pairs one device, once. Send it to that person only.</T>
        )
      }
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
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        <T>Show QR code</T>
      </Button>
      <MemberLinkDialog link={link} url={url} mine={mine} open={open} onOpenChange={setOpen} />
    </MultiplayerItemRow>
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

function MemberRow({
  member,
  people,
  onEditName,
  onLink,
  onRemoveKey,
  onRemove,
}: {
  readonly member: Member;
  readonly people: MultiplayerPeople;
  readonly onEditName: () => void;
  readonly onLink: () => Promise<unknown>;
  readonly onRemoveKey: (keyId: string) => Promise<unknown>;
  readonly onRemove: () => Promise<unknown>;
}) {
  const gt = useGT();
  const [busy, during] = useBusy();
  const { isMe, canRename, canLinkDevice, canRemove, removableKeys } = memberActions(
    people,
    member,
  );
  const isNew = member.devices === 0;
  const devices = gt`${plural(
    { count: member.devices },
    {
      one: part`${{ count: member.devices }} device`,
      other: part`${{ count: member.devices }} devices`,
    },
  )}`;
  return (
    <>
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
        {canRename ? (
          <Button size="xs" variant="ghost-muted" onClick={onEditName}>
            <T>Change name</T>
          </Button>
        ) : null}
        {canLinkDevice ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void during(onLink)}>
            {isNew ? <T>New link</T> : <T>Add a device</T>}
          </Button>
        ) : null}
        {canRemove ? (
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
      {removableKeys.map((key) => (
        <MultiplayerItemRow
          key={key}
          description={null}
          title={<code className="select-all break-all text-xs">{key}</code>}
        >
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={busy}
            onClick={() => void during(() => onRemoveKey(key))}
          >
            <T>Remove key</T>
          </Button>
        </MultiplayerItemRow>
      ))}
    </>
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
