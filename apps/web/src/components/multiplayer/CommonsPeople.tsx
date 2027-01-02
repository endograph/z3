import { memberStatus } from "@t3tools/client-runtime/commons-share";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import {
  isMemberLinkUsed,
  isSignInLink,
  listedMembers,
  memberActions,
  newMemberLink,
  type NewMemberLink,
} from "@t3tools/client-runtime/member-people";
import { SIGN_IN_WITH_INVITED_EMAIL } from "@t3tools/client-runtime/own-sign-in";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Member, MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { T, useGT, useMessages } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useOwnSignIn } from "~/state/multiplayer";
import { readInviteAddress } from "~/state/threadSharing";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { MemberLinkDialog } from "./MemberLinkCode";
import { sharedPairingUrl } from "./pairingLinks";
import { LinkField, LocalOnly, PeopleList, PersonRow } from "./ShareParts";
import { useMultiplayerAction } from "./useMultiplayerAction";

/** The link to send. Without a token it only opens sign-in, and is the same for everyone. */
export function readCommonsLink(environmentId: EnvironmentId, token = "") {
  const { url, isLocalOnly } = readInviteAddress(environmentId);
  return { url: sharedPairingUrl(memberPairingUrl(url, token)), isLocalOnly };
}

/** A link just made for someone, until they used it. */
export function MemberLinkField({
  environmentId,
  people,
  link,
  mine = false,
  hasTitle = false,
  hidesLocalOnly = false,
  startsWithCode = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly link: NewMemberLink;
  readonly mine?: boolean;
  /** Where no row above says whose it is. */
  readonly hasTitle?: boolean;
  /** Where the window says it once for all links. */
  readonly hidesLocalOnly?: boolean;
  readonly startsWithCode?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const ownSignIn = useOwnSignIn(environmentId);
  const [open, setOpen] = useState(startsWithCode);
  if (isMemberLinkUsed(people, link)) return null;
  const { url, isLocalOnly } = readCommonsLink(environmentId, link.token);
  const label = gt`Link for ${{ name: link.name }}`;
  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      {hasTitle ? <p className="text-sm font-medium">{label}</p> : null}
      <LinkField label={label} url={url} />
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {ownSignIn ? (
            m(SIGN_IN_WITH_INVITED_EMAIL)
          ) : isSignInLink(link.token) ? (
            <T>Sign in with the invited email or public key.</T>
          ) : (
            <T>It pairs one device, once. Send it to that person only.</T>
          )}
        </p>
        <Button size="xs" variant="ghost-muted" onClick={() => setOpen(true)}>
          <T>Show QR code</T>
        </Button>
      </div>
      {isLocalOnly && !hidesLocalOnly ? <LocalOnly /> : null}
      <MemberLinkDialog link={link} url={url} mine={mine} open={open} onOpenChange={setOpen} />
    </div>
  );
}

/** Everyone in the commons, each with what this person may do about them. */
export function CommonsPeople({
  environmentId,
  people,
  hidesLocalOnly = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly hidesLocalOnly?: boolean;
}) {
  return (
    <PeopleList>
      {listedMembers(people).map((member) => (
        <MemberRow
          key={member.id}
          environmentId={environmentId}
          people={people}
          member={member}
          hidesLocalOnly={hidesLocalOnly}
        />
      ))}
    </PeopleList>
  );
}

function MemberRow({
  environmentId,
  people,
  member,
  hidesLocalOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly member: Member;
  readonly hidesLocalOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const run = useMultiplayerAction(environmentId);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const [editsName, setEditsName] = useState(false);
  const { isMe, canRename, canLinkDevice, canRemove, removableKeys } = memberActions(
    people,
    member,
  );
  const during = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };
  const createLink = async () => {
    const action = { type: "device.link", memberId: member.id } as const;
    const result = await run(action);
    if (result) setLink(newMemberLink(people, member.name, action, result));
  };
  const removeKey = async (keyId: string) => {
    const confirmed = await requestConfirmDialog(gt`Remove this key and sign out its devices?`, {
      details: keyId,
      variant: "destructive",
    });
    if (confirmed) await run({ type: "member.key.remove", memberId: member.id, keyId });
  };
  const remove = async () => {
    const confirmed = await requestConfirmDialog(
      gt`Remove ${{ name: member.name }}?\nTheir devices are signed out, their agents stop, and their coding agent accounts are signed out here. Their messages stay, and so do other logins they added.`,
      { variant: "destructive" },
    );
    if (confirmed) await run({ type: "member.remove", memberId: member.id });
  };
  return (
    <PersonRow
      name={member.name}
      email={member.email}
      isMe={isMe}
      status={memberStatus(member, m)}
      actions={
        canLinkDevice || canRemove ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`More actions for ${{ name: member.name }}`}
                />
              }
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              {canRename ? (
                <MenuItem onClick={() => setEditsName(true)}>
                  <T>Change name</T>
                </MenuItem>
              ) : null}
              {canLinkDevice ? (
                <MenuItem onClick={() => void during(createLink)}>
                  {member.devices === 0 ? <T>New link</T> : <T>Add a device</T>}
                </MenuItem>
              ) : null}
              {removableKeys.map((keyId) => (
                <MenuItem key={keyId} onClick={() => void during(() => removeKey(keyId))}>
                  {gt`Remove key …${{ end: keyId.slice(-6) }}`}
                </MenuItem>
              ))}
              {canRemove ? (
                <MenuItem variant="destructive" onClick={() => void during(remove)}>
                  {gt({ context: "verb, remove a person" })`Remove`}
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null
      }
    >
      {editsName ? (
        <OwnNameForm
          initial={member.name}
          onClose={() => setEditsName(false)}
          onSave={async (name) => (await run({ type: "name.set", name })) !== null}
        />
      ) : null}
      {link === null ? null : (
        <MemberLinkField
          key={link.token}
          environmentId={environmentId}
          people={people}
          link={link}
          mine={isMe}
          hidesLocalOnly={hidesLocalOnly}
          startsWithCode={!isSignInLink(link.token)}
        />
      )}
    </PersonRow>
  );
}

function OwnNameForm({
  initial,
  onClose,
  onSave,
}: {
  readonly initial: string;
  readonly onClose: () => void;
  readonly onSave: (name: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const id = useId();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        void onSave(name.trim()).then((saved) => {
          setBusy(false);
          if (saved) onClose();
        });
      }}
    >
      <Label htmlFor={id}>{gt`Your name`}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          size="sm"
          autoComplete="off"
          autoFocus
          maxLength={40}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <Button size="sm" variant="ghost-muted" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={busy || name.trim() === "" || name.trim() === initial}
        >
          {gt({ context: "verb, save a form" })`Save`}
        </Button>
      </div>
    </form>
  );
}
