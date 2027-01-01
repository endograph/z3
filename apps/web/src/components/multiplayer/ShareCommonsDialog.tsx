import { useAtomValue } from "@effect/atom-react";
import {
  type AddedPeople,
  addedPeople,
  addPeople,
  addPeopleLabel,
  afterAdding,
  alreadyHere,
  SIGN_IN_LIST_NOTE,
  confirmInvites,
  dropInvitee,
  hasInvites,
  hasKeysForOne,
  type InviteDraft,
  type Invitee,
  KEYS_FOR_ONE,
  knownEmails,
  MEMBER_NAME_MAX_LENGTH,
  needsJoinLink,
  EMAIL_NEEDS_ADDRESS,
  NO_EMAIL_INVITES,
  NO_INVITES,
  notAnEmail,
  renameInvitee,
  settleInvites,
  typeInvites,
  whoCanJoin,
} from "@t3tools/client-runtime/commons-share";
import { COMMONS_INVITE_NOTE } from "@t3tools/client-runtime/member-join";
import { isMemberLinkUsed, type NewMemberLink } from "@t3tools/client-runtime/member-people";
import type { ThreadAccess } from "@t3tools/client-runtime/state/multiplayer";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { T, useGT, useMessages, Var } from "gt-react";
import { LinkIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentLabel } from "~/state/environments";
import { useOwnSignIn } from "~/state/multiplayer";
import { multiplayerEnvironment } from "~/state/threads";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { CommonsPeople, MemberLinkField, readCommonsLink } from "./CommonsPeople";
import { shareCommonsDialog } from "./shareCommonsDialogState";
import { LocalOnly, ShareSection } from "./ShareParts";
import { useMultiplayerAction } from "./useMultiplayerAction";

export function ShareCommonsDialogHost() {
  const request = useAtomValue(shareCommonsDialog.atom);
  if (request === null) return null;
  const close = () => shareCommonsDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ShareCommonsDialog environmentId={request.environmentId} onClose={close} />
    </DialogWindow>
  );
}

/** Who is in a commons, how to add people to it, and the link to send them. */
function ShareCommonsDialog({
  environmentId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const people = useAtomValue(multiplayerEnvironment.peopleAtom(environmentId));
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const label = useEnvironmentLabel(environmentId) ?? gt`this environment`;
  const [adding, setAdding] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // What failed would be lost with the window.
        if (!open && !adding) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>
              Share{" "}
              <bdi>
                <Var>{label}</Var>
              </bdi>
            </T>
          </DialogTitle>
        </DialogHeader>
        {people?.shared ? (
          <ShareCommons
            environmentId={environmentId}
            people={people}
            access={access}
            adding={adding}
            onAdding={setAdding}
            onClose={onClose}
          />
        ) : (
          <DialogPanel>
            <p className="text-sm text-muted-foreground">
              <T>Connect to a commons to see its people.</T>
            </p>
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function ShareCommons({
  environmentId,
  people,
  access,
  adding,
  onAdding,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly access: ThreadAccess | null;
  readonly adding: boolean;
  readonly onAdding: (adding: boolean) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const refusal = useRef("");
  const run = useMultiplayerAction(environmentId, (reason) => {
    refusal.current = reason;
  });
  const [hasCopied, setHasCopied] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ onCopy: () => setHasCopied(true) });
  const ownSignIn = useOwnSignIn(environmentId);
  const byEmail = access?.canInvite === true;
  const [draft, setDraft] = useState(NO_INVITES);
  const [withoutEmail, setWithoutEmail] = useState(false);
  const [name, setName] = useState("");
  const [oneTimeLink, setOneTimeLink] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<AddedPeople | null>(null);
  const [links, setLinks] = useState<ReadonlyArray<NewMemberLink>>([]);

  const known = knownEmails(people, access?.contacts);
  const usesEmail = byEmail && !withoutEmail;
  const isAdding = usesEmail ? hasInvites(draft) : withoutEmail || name.trim() !== "";
  const link = readCommonsLink(environmentId);
  const openLinks = links.filter((created) => !isMemberLinkUsed(people, created));
  // Without email sign-in, it lets in nobody who has a link of their own to use.
  const offersLink = byEmail || openLinks.length === 0;
  // Nobody hears that they were added until they get the link.
  const leadsWithLink = offersLink && !isAdding && !hasCopied && needsJoinLink(added);

  const enter = (next: InviteDraft) => {
    setDraft(next);
    setAdded(null);
  };
  const reset = () => {
    setDraft(NO_INVITES);
    setWithoutEmail(false);
    setName("");
    setOneTimeLink(false);
    setProblem(null);
  };
  const add = async (invitees: ReadonlyArray<Invitee>) => {
    onAdding(true);
    setAdded(null);
    const result = await addPeople(
      invitees,
      { keys: draft.keys, oneTimeLink: oneTimeLink || (!usesEmail && draft.keys.trim() === "") },
      people,
      async (action) => (await run(action)) ?? { refused: refusal.current || gt`Try again.` },
      m,
    );
    onAdding(false);
    if (result.names.length > 0) {
      setAdded(result);
      setHasCopied(false);
    }
    setLinks((before) => [...before, ...result.links]);
    return result;
  };
  const submit = async () => {
    if (adding) return;
    if (!usesEmail) {
      const { failed } = await add([{ email: "", name, suggestedName: name }]);
      if (failed[0] === undefined) reset();
      else setProblem(failed[0].problem ?? null);
      return;
    }
    const next = confirmInvites(draft, known);
    setDraft(next.draft);
    if (!next.ready) return;
    const result = await add(next.draft.people);
    const left = afterAdding(next.draft, result);
    if (hasInvites(left)) setDraft(left);
    else reset();
  };

  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-6">
          {people.canManage ? (
            <form
              id={formId}
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {access?.emailOriginMissing ? (
                <p role="alert" className="text-xs text-destructive">
                  {m(EMAIL_NEEDS_ADDRESS)}
                </p>
              ) : access !== null && !byEmail ? (
                <p className="text-xs text-muted-foreground">{m(NO_EMAIL_INVITES)}</p>
              ) : null}
              {usesEmail ? (
                <div className="flex flex-col gap-1.5">
                  <Input
                    data-broadcast-field
                    inputMode="email"
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-label={gt`Add people by email`}
                    aria-invalid={draft.invalid.length > 0}
                    placeholder={gt`Add people by email`}
                    disabled={adding}
                    value={draft.text}
                    onChange={(event) =>
                      enter(typeInvites(draft, event.currentTarget.value, known))
                    }
                    onPaste={(event) => {
                      const pasted = event.clipboardData.getData("text");
                      // The field has one line and would join the addresses of a list.
                      if (!/[\r\n]/u.test(pasted.trim())) return;
                      event.preventDefault();
                      enter(settleInvites(draft, `${draft.text}\n${pasted}`, known));
                    }}
                  />
                  <div className="flex flex-col gap-1 empty:hidden" aria-live="polite">
                    {draft.invalid.length === 0 ? null : (
                      <p data-broadcast-private className="text-xs wrap-anywhere text-destructive">
                        {notAnEmail(draft.invalid, m)}
                      </p>
                    )}
                    {draft.here.length === 0 ? null : (
                      <p
                        data-broadcast-private
                        className="text-xs wrap-anywhere text-muted-foreground"
                      >
                        {alreadyHere(draft.here, m)}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <TextField
                  label={gt`Name`}
                  value={name}
                  maxLength={MEMBER_NAME_MAX_LENGTH}
                  autoFocus={withoutEmail}
                  disabled={adding}
                  onChange={setName}
                />
              )}
              {usesEmail && draft.people.length > 0 ? (
                <ShareSection title={<T>Check their names</T>}>
                  <ul className="flex flex-col gap-2">
                    {draft.people.map((person) => (
                      <InviteeRow
                        key={person.email}
                        person={person}
                        disabled={adding}
                        onRename={(next) => setDraft(renameInvitee(draft, person.email, next))}
                        onDrop={() => setDraft(dropInvitee(draft, person.email))}
                      />
                    ))}
                  </ul>
                </ShareSection>
              ) : null}
              {isAdding ? (
                <>
                  {ownSignIn ? null : (
                    <MoreOptions>
                      {!usesEmail || draft.people.length === 1 || draft.keys !== "" ? (
                        <TextField
                          label={gt`Allowed public keys, separated by commas`}
                          value={draft.keys}
                          disabled={adding}
                          onChange={(keys) => setDraft({ ...draft, keys })}
                        />
                      ) : null}
                      {usesEmail || draft.keys.trim() !== "" ? (
                        <Label>
                          <Checkbox checked={oneTimeLink} onCheckedChange={setOneTimeLink} />
                          <T>Also require a one-time invite link</T>
                        </Label>
                      ) : null}
                    </MoreOptions>
                  )}
                  {hasKeysForOne(draft) ? (
                    <p role="alert" className="text-xs text-destructive">
                      {m(KEYS_FOR_ONE)}
                    </p>
                  ) : null}
                  {problem === null ? null : (
                    <p role="alert" className="text-xs text-destructive">
                      {problem}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">{m(COMMONS_INVITE_NOTE)}</p>
                </>
              ) : byEmail && !ownSignIn ? (
                <div className="-ms-2">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => {
                      setWithoutEmail(true);
                      setAdded(null);
                    }}
                  >
                    <T>Invite someone without an email</T>
                  </Button>
                </div>
              ) : null}
            </form>
          ) : null}
          {added === null && openLinks.length === 0 ? null : (
            <div className="flex flex-col gap-3" aria-live="polite">
              {added === null ? null : (
                <div className="flex flex-col gap-1">
                  <p className="text-sm text-foreground">{addedPeople(added, m)}</p>
                  {added.byEmail && !ownSignIn ? (
                    <p className="text-xs text-muted-foreground">{m(SIGN_IN_LIST_NOTE)}</p>
                  ) : null}
                </div>
              )}
              {link.isLocalOnly && openLinks.length > 0 ? <LocalOnly /> : null}
              {openLinks.map((created) => (
                <MemberLinkField
                  key={created.token}
                  environmentId={environmentId}
                  people={people}
                  link={created}
                  hasTitle
                  hidesLocalOnly
                />
              ))}
            </div>
          )}
          {isAdding ? null : (
            <>
              {offersLink ? (
                <ShareSection title={<T>Who can join</T>}>
                  <p className="text-xs text-muted-foreground">
                    {m(whoCanJoin(people.canManage, byEmail))}
                  </p>
                  {link.isLocalOnly && openLinks.length === 0 ? <LocalOnly /> : null}
                </ShareSection>
              ) : null}
              <ShareSection title={<T>People with access</T>}>
                <CommonsPeople environmentId={environmentId} people={people} hidesLocalOnly />
              </ShareSection>
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        {offersLink ? (
          <div className="flex sm:me-auto">
            <Button
              variant={leadsWithLink ? "default" : "outline"}
              className="max-sm:grow"
              onClick={() => copyToClipboard(link.url)}
            >
              <LinkIcon aria-hidden />
              {isCopied ? gt`Copied` : gt`Copy join link`}
            </Button>
          </div>
        ) : null}
        {isAdding ? (
          <>
            <Button variant="ghost-muted" disabled={adding} onClick={reset}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={adding || (usesEmail ? hasKeysForOne(draft) : name.trim() === "")}
            >
              {adding ? (
                <T>Adding…</T>
              ) : usesEmail && draft.people.length === 0 ? (
                gt({ context: "button, goes to the next step" })`Next`
              ) : (
                addPeopleLabel(usesEmail ? draft.people.length : 1, m)
              )}
            </Button>
          </>
        ) : (
          <Button variant={leadsWithLink ? "ghost-muted" : "default"} onClick={onClose}>
            <T>Done</T>
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function InviteeRow({
  person,
  disabled,
  onRename,
  onDrop,
}: {
  readonly person: Invitee;
  readonly disabled: boolean;
  readonly onRename: (name: string) => void;
  readonly onDrop: () => void;
}) {
  const gt = useGT();
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <div className="grid min-w-0 flex-1 items-center gap-x-3 gap-y-1 sm:grid-cols-2">
          <Input
            size="sm"
            autoComplete="off"
            aria-label={gt`Name for ${{ email: person.email }}`}
            maxLength={MEMBER_NAME_MAX_LENGTH}
            placeholder={person.suggestedName}
            disabled={disabled}
            value={person.name}
            onChange={(event) => onRename(event.currentTarget.value)}
          />
          <span
            dir="ltr"
            data-broadcast-private
            className="text-xs wrap-anywhere text-muted-foreground"
          >
            {person.email}
          </span>
        </div>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={disabled}
          aria-label={gt`Leave out ${{ email: person.email }}`}
          onClick={onDrop}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {person.problem === undefined ? null : (
        <p role="alert" data-broadcast-private className="text-xs text-destructive">
          {person.problem}
        </p>
      )}
    </li>
  );
}

function MoreOptions({ children }: { readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="-ms-2">
        <Button size="xs" variant="ghost-muted" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <T>Less options</T> : <T>More options</T>}
        </Button>
      </div>
      {open ? children : null}
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  ...props
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly maxLength?: number;
  readonly autoFocus?: boolean;
  readonly disabled: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        {...props}
        id={id}
        size="sm"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}
