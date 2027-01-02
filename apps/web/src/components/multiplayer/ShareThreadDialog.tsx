import { useAtomValue } from "@effect/atom-react";
import {
  anonymousLinkDenial,
  FOLLOWS_WARNING,
  hasLiveLink,
  INVITED_CAN,
  LIVE_LINK_WARNING,
  matchingContacts,
  type ThreadPerson,
  threadPersonStatus,
  typedContact,
} from "@t3tools/client-runtime/state/thread-access";
import type { MultiplayerState, ThreadAccess } from "@t3tools/client-runtime/state/multiplayer";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { GuestShareId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadInviteContact } from "@t3tools/contracts/multiplayer";
import { buildThreadInviteUrl } from "@t3tools/shared/remote";
import { T, useGT, useMessages, Var } from "gt-react";
import { LinkIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useEnvironmentLabel } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useThreadFollows } from "~/state/threadFollows";
import { readInviteAddress, useThreadPeople } from "~/state/threadSharing";
import { useAtomCommand } from "~/state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { StopSharingButton } from "../chat/GuestShareControls";
import { Alert, AlertDescription } from "../ui/alert";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../ui/autocomplete";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { MemberAvatar } from "./MemberAvatar";
import { shareThreadDialog } from "./shareThreadDialogState";
import { useMultiplayerAction } from "./useMultiplayerAction";

export function ShareThreadDialogHost() {
  const request = useAtomValue(shareThreadDialog.atom);
  if (request === null) return null;
  const close = () => shareThreadDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ShareThreadDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function ShareThreadDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const { access, commons, people } = useThreadPeople(threadRef);
  // An older server lets this app make a link without saying so.
  const canShare = access?.canShare ?? commons === null;
  const invited = people.filter(({ kind }) => kind !== "member");
  const isFollowing = (useThreadFollows(threadRef)?.follows.length ?? 0) > 0;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Share thread</T>
          </DialogTitle>
          <DialogDescription>
            {canShare ? m(INVITED_CAN) : <T>Who can open this thread.</T>}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-6">
            {canShare && access !== null ? (
              <InvitePerson
                threadRef={threadRef}
                access={access}
                people={people}
                isFollowing={isFollowing}
              />
            ) : null}
            {canShare || invited.length > 0 ? (
              <Section title={<T>Invited to this thread</T>}>
                {invited.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    <T>Nobody yet.</T>
                  </p>
                ) : (
                  <ul className="flex flex-col gap-3">
                    {invited.map((person) => (
                      <InvitedRow
                        key={person.id}
                        threadRef={threadRef}
                        person={person}
                        canShare={canShare}
                      />
                    ))}
                  </ul>
                )}
                {isFollowing && hasLiveLink(people) ? (
                  <Warning>{m(LIVE_LINK_WARNING)}</Warning>
                ) : null}
                {canShare ? (
                  <CreateLink
                    threadRef={threadRef}
                    isOlderServer={access === null}
                    hasLink={hasLiveLink(people)}
                  />
                ) : null}
              </Section>
            ) : null}
            {commons === null ? null : <Everyone threadRef={threadRef} commons={commons} />}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function Section({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className="text-sm font-medium text-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

const Warning = ({ children }: { readonly children: ReactNode }) => (
  <Alert variant="warning">
    <AlertDescription>{children}</AlertDescription>
  </Alert>
);

function LinkField({ label, url }: { readonly label: string; readonly url: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex items-center gap-2">
      <Input
        data-broadcast-field
        readOnly
        size="sm"
        font="mono"
        aria-label={label}
        value={url}
        onFocus={(event) => event.currentTarget.select()}
      />
      <Button size="sm" variant="outline" onClick={() => copyToClipboard(url)}>
        {isCopied ? gt`Copied` : gt({ context: "verb, copy a link" })`Copy`}
      </Button>
    </div>
  );
}

/** Only while nothing but this computer can reach the environment. */
const LocalOnly = () => (
  <Warning>
    <T>
      This link opens on this computer only. To let others in, turn on network access or T3 Connect
      in Settings, under Environments.
    </T>
  </Warning>
);

function InvitePerson({
  threadRef,
  access,
  people,
  isFollowing,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly access: ThreadAccess;
  readonly people: ReadonlyArray<ThreadPerson>;
  readonly isFollowing: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const run = useMultiplayerAction(threadRef.environmentId);
  const emailId = useId();
  const nameId = useId();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<(ThreadInviteContact & { token: string }) | null>(null);
  const typed = typedContact(name, email);
  const [suggesting, setSuggesting] = useState(false);
  const contacts = matchingContacts(
    access.contacts.filter((contact) => !people.some((person) => person.email === contact.email)),
    email,
  );

  if (!access.canInvite) {
    return (
      <Section title={<T>Invite someone</T>}>
        <p className="text-sm text-muted-foreground">
          <T>Inviting by email is not set up on this machine.</T>
        </p>
      </Section>
    );
  }
  const invite = async () => {
    if (typed === null) return;
    setBusy(true);
    const result = await run({ type: "thread.invite", threadId: threadRef.threadId, ...typed });
    setBusy(false);
    if (result?.token === undefined) return;
    setSuggesting(false);
    setCreated({ ...typed, token: result.token });
    setEmail("");
    setName("");
  };
  const address = created === null ? null : readInviteAddress(threadRef.environmentId);
  return (
    <Section title={<T>Invite someone</T>}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void invite();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={emailId}>
              <T>Email</T>
            </Label>
            <Autocomplete
              items={contacts}
              itemToStringValue={(contact: ThreadInviteContact) => contact.email}
              mode="none"
              openOnInputClick
              open={suggesting}
              onOpenChange={setSuggesting}
              value={email}
              onValueChange={(value) => {
                setEmail(value);
                const known = access.contacts.find(
                  (contact) => contact.email === value.trim().toLowerCase(),
                );
                if (known !== undefined) setName(known.name);
              }}
            >
              <AutocompleteInput
                id={emailId}
                size="sm"
                type="email"
                inputMode="email"
                autoComplete="off"
                spellCheck={false}
              />
              {contacts.length === 0 ? null : (
                <AutocompletePopup>
                  <AutocompleteList>
                    {contacts.map((contact) => (
                      <AutocompleteItem key={contact.email} value={contact}>
                        <span dir="auto" className="min-w-0 truncate">
                          {contact.name}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {contact.email}
                        </span>
                      </AutocompleteItem>
                    ))}
                  </AutocompleteList>
                </AutocompletePopup>
              )}
            </Autocomplete>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameId}>{gt`Name`}</Label>
            <Input
              id={nameId}
              size="sm"
              dir="auto"
              autoComplete="off"
              maxLength={40}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </div>
        </div>
        {isFollowing ? <Warning>{m(FOLLOWS_WARNING)}</Warning> : null}
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy || typed === null}>
            {gt({ context: "verb, let a person into this thread" })`Invite`}
          </Button>
        </div>
      </form>
      {created === null || address === null ? null : (
        <div className="flex flex-col gap-2" aria-live="polite">
          <LinkField
            key={created.token}
            label={gt`Link for ${{ name: created.name }}`}
            url={buildThreadInviteUrl(address.url, created.token)}
          />
          <p className="text-xs text-muted-foreground">
            <T>
              Send this link to{" "}
              <bdi>
                <Var>{created.name}</Var>
              </bdi>
              . Only they can use it, by signing in with <Var>{created.email}</Var>.
            </T>
          </p>
          {address.isLocalOnly ? <LocalOnly /> : null}
        </div>
      )}
    </Section>
  );
}

function CreateLink({
  threadRef,
  isOlderServer,
  hasLink,
}: {
  readonly threadRef: ScopedThreadRef;
  /** It keeps one link per thread, and a new one would silently end that. */
  readonly isOlderServer: boolean;
  readonly hasLink: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denial = anonymousLinkDenial(config, m);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const run = useMultiplayerAction(environmentId, setFailure);
  const createOnOlderServer = useAtomCommand(serverEnvironment.createGuestShare, {
    reportFailure: false,
  });
  const create = async () => {
    setBusy(true);
    setFailure(null);
    setUrl(null);
    if (isOlderServer) {
      const result = await createOnOlderServer({ environmentId, input: { threadId } });
      if (result._tag === "Success") setUrl(result.value.url);
      else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setFailure(error instanceof Error ? error.message : gt`Could not create a guest link.`);
      }
    } else {
      setUrl((await run({ type: "thread.link.create", threadId }))?.url ?? null);
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={busy || denial !== null || (isOlderServer && hasLink)}
        onClick={() => void create()}
      >
        <LinkIcon aria-hidden />
        <T>Create anonymous link</T>
      </Button>
      <p className="text-xs text-muted-foreground">
        {denial ?? (
          <T>The first browser that opens it can read this thread. It ends after 24 hours.</T>
        )}
      </p>
      {failure === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {failure}
        </p>
      )}
      {url === null || !hasLink ? null : (
        <div className="w-full" aria-live="polite">
          <LinkField key={url} label={gt`Anonymous link`} url={url} />
        </div>
      )}
    </div>
  );
}

function InvitedRow({
  threadRef,
  person,
  canShare,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly person: ThreadPerson;
  readonly canShare: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const run = useMultiplayerAction(threadRef.environmentId);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ readonly url: string; readonly isLocalOnly: boolean } | null>(
    null,
  );
  const { copyToClipboard } = useCopyToClipboard();
  const hasLink =
    canShare &&
    person.endedBy === "thread.access.remove" &&
    (person.kind === "invited" || !person.opened);
  const copyLink = async () => {
    setBusy(true);
    const result = await run({ type: "thread.access.link", id: person.id });
    setBusy(false);
    const address = readInviteAddress(threadRef.environmentId);
    const next =
      result?.token !== undefined
        ? { ...address, url: buildThreadInviteUrl(address.url, result.token) }
        : result?.url !== undefined
          ? { url: result.url, isLocalOnly: false }
          : null;
    setLink(next);
    if (next !== null) copyToClipboard(next.url);
  };
  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <MemberAvatar member={person} />
        <div className="min-w-0 flex-1 basis-48">
          <p className="flex min-w-0 items-baseline gap-2 text-sm">
            <bdi className="truncate font-medium">{person.name}</bdi>
            {person.email === undefined ? null : (
              <span className="truncate text-xs text-muted-foreground">{person.email}</span>
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {person.unverifiedName === undefined ? null : (
              <>
                <T>
                  Calls themselves{" "}
                  <bdi>
                    <Var>{person.unverifiedName}</Var>
                  </bdi>
                  , not verified.
                </T>{" "}
              </>
            )}
            {threadPersonStatus(person, now, m)}
          </p>
        </div>
        {hasLink && link === null ? (
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => void copyLink()}>
            <T>Copy link</T>
          </Button>
        ) : null}
        {canShare ? <RemoveAccessButton threadRef={threadRef} person={person} /> : null}
      </div>
      {hasLink && link !== null ? (
        <>
          <LinkField label={gt`Link for ${{ name: person.name }}`} url={link.url} />
          {link.isLocalOnly ? <LocalOnly /> : null}
        </>
      ) : null}
    </li>
  );
}

export function RemoveAccessButton({
  threadRef,
  person,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly person: Pick<ThreadPerson, "id" | "name" | "endedBy">;
}) {
  const gt = useGT();
  const run = useMultiplayerAction(threadRef.environmentId);
  const [busy, setBusy] = useState(false);
  if (person.endedBy !== "thread.access.remove") {
    return <StopSharingButton threadRef={threadRef} shareId={GuestShareId.make(person.id)} />;
  }
  return (
    <Button
      size="xs"
      variant="destructive-outline"
      disabled={busy}
      aria-label={gt`Remove ${{ name: person.name }}`}
      onClick={async () => {
        setBusy(true);
        await run({ type: "thread.access.remove", id: person.id });
        setBusy(false);
      }}
    >
      {gt({ context: "verb, remove a person" })`Remove`}
    </Button>
  );
}

/** Who works in the commons, which the People page decides. */
function Everyone({
  threadRef,
  commons,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly commons: MultiplayerState;
}) {
  const gt = useGT();
  const label = useEnvironmentLabel(threadRef.environmentId) ?? gt`this environment`;
  return (
    <Section
      title={
        <T>
          Everyone in{" "}
          <bdi>
            <Var>{label}</Var>
          </bdi>
        </T>
      }
    >
      <ul className="flex flex-wrap gap-x-4 gap-y-2">
        {commons.people.members
          .filter((member) => !member.removed)
          .map((member) => (
            <li key={member.id} className="flex min-w-0 items-center gap-1.5 text-sm">
              <MemberAvatar member={member} />
              <bdi className="truncate">{member.name}</bdi>
              {member.id === commons.people.me ? (
                <span className="text-muted-foreground">
                  {gt({ context: "marks yourself in a list of people" })`You`}
                </span>
              ) : null}
            </li>
          ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        <T>They can read every thread here. Manage who belongs under People in Settings.</T>
      </p>
    </Section>
  );
}
