import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import type { MultiplayerState, ThreadAccess } from "@t3tools/client-runtime/state/multiplayer";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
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
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadInviteContact } from "@t3tools/contracts/multiplayer";
import { buildThreadInviteUrl } from "@t3tools/shared/remote";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Share } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { RowPressable } from "../../components/ui/RowPressable";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useNowMinuteMs } from "../../lib/clock";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { followReach } from "../../state/threadFollows";
import { environmentThreadDetails } from "../../state/threads";
import { readInviteAddress, useThreadPeople } from "../../state/threadSharing";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { SendLinkRows } from "../settings/access/PairingLinkDetails";
import { MemberAvatar } from "./MemberAvatar";
import { useMultiplayerAction } from "./useMultiplayer";
import { useRemoveAccess } from "./useRemoveAccess";

const NAME_MAX_LENGTH = 40;
const SHOWN_CONTACTS = 3;

export function ShareThreadSheet({ route }: StaticScreenProps<ScopedThreadRef>) {
  const threadRef = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { access, commons, people } = useThreadPeople(threadRef);
  // An older server lets this app make a link without saying so.
  const canShare = access?.canShare ?? commons === null;
  const invited = people.filter(({ kind }) => kind !== "member");
  const isFollowing = useAtomValue(
    followReach.rowsAtom(threadRef),
    (rows) => (rows?.follows.length ?? 0) > 0,
  );
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-6 px-5 pt-2"
      header={<SheetHeader title={gt`Share thread`} onClose={() => navigation.goBack()} />}
    >
      <Text textRole="footnote" className="px-2 text-foreground-muted">
        {canShare ? m(INVITED_CAN) : gt`Who can open this thread.`}
      </Text>
      {canShare && access !== null ? (
        <InvitePerson
          threadRef={threadRef}
          access={access}
          people={people}
          isFollowing={isFollowing}
        />
      ) : null}
      {canShare || invited.length > 0 ? (
        <ListSection separated title={gt`Invited to this thread`}>
          {invited.length === 0 ? (
            <Text className="px-4 py-4 text-foreground-muted">
              <T>Nobody yet.</T>
            </Text>
          ) : (
            invited.map((person) => (
              <InvitedRow
                key={person.id}
                threadRef={threadRef}
                person={person}
                canShare={canShare}
              />
            ))
          )}
        </ListSection>
      ) : null}
      {isFollowing && hasLiveLink(people) ? (
        <Notice tone="warning" message={m(LIVE_LINK_WARNING)} />
      ) : null}
      {canShare ? (
        <CreateLink
          threadRef={threadRef}
          isOlderServer={access === null}
          hasLink={hasLiveLink(people)}
        />
      ) : null}
      {commons === null ? null : <Everyone threadRef={threadRef} commons={commons} />}
    </FitSheet>
  );
}

function LocalOnly() {
  const gt = useGT();
  return (
    <Notice
      tone="warning"
      message={gt`Other people may not reach this link. To let them in, turn on network access or T3 Connect on the computer, in Settings under Environments.`}
    />
  );
}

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
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<(ThreadInviteContact & { token: string }) | null>(null);
  const typed = typedContact(name, email);
  if (!access.canInvite) {
    return (
      <ListSection title={gt`Invite someone`}>
        <Text className="px-4 py-4 text-foreground-muted">
          <T>Inviting by email is not set up on this machine.</T>
        </Text>
      </ListSection>
    );
  }
  const contacts = matchingContacts(
    access.contacts.filter((contact) => !people.some((person) => person.email === contact.email)),
    email,
  ).slice(0, SHOWN_CONTACTS);
  const invite = async () => {
    if (typed === null || busy) return;
    setBusy(true);
    const result = await run({ type: "thread.invite", threadId: threadRef.threadId, ...typed });
    setBusy(false);
    if (result?.token === undefined) return;
    setCreated({ ...typed, token: result.token });
    setEmail("");
    setName("");
  };
  const address = created === null ? null : readInviteAddress(threadRef.environmentId);
  return (
    <>
      <ListSection separated title={gt`Invite someone`}>
        <ListInputRow
          label={gt`Email`}
          keyboard="email"
          value={email}
          onChangeText={setEmail}
          disabled={busy}
        />
        {contacts.map((contact) => (
          <ListActionRow
            key={contact.email}
            leading={<MemberAvatar name={contact.name} />}
            label={contact.name}
            description={contact.email}
            disabled={busy}
            onPress={() => {
              setEmail(contact.email);
              setName(contact.name);
            }}
          />
        ))}
        <ListInputRow
          label={gt`Name`}
          value={name}
          onChangeText={(next) => setName(next.slice(0, NAME_MAX_LENGTH))}
          disabled={busy}
          returnKeyType="done"
          onSubmit={() => void invite()}
        />
        <ListActionRow
          icon="person.badge.plus"
          label={gt({ context: "verb, let a person into this thread" })`Invite`}
          disabled={typed === null}
          loading={busy}
          onPress={() => void invite()}
        />
      </ListSection>
      {isFollowing ? <Notice tone="warning" message={m(FOLLOWS_WARNING)} /> : null}
      {created === null || address === null ? null : (
        <>
          <ListSection
            separated
            title={gt`Link for ${{ name: created.name }}`}
            footer={gt`Send this link to ${{ name: created.name }}. Only they can use it, by signing in with ${{ email: created.email }}.`}
          >
            <SendLinkRows url={buildThreadInviteUrl(address.url, created.token)} />
          </ListSection>
          {address.isLocalOnly ? <LocalOnly /> : null}
        </>
      )}
    </>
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
  const denial = anonymousLinkDenial(
    useAtomValue(serverEnvironment.configValueAtom(environmentId)),
    m,
  );
  const isLoaded = useAtomValue(
    environmentThreadDetails.quietThreadAtom(threadRef),
    (thread) => thread !== null,
  );
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const run = useMultiplayerAction(environmentId);
  const createOnOlderServer = useAtomCommand(serverEnvironment.createGuestShare, {
    reportFailure: false,
  });
  const create = async () => {
    setBusy(true);
    setUrl(null);
    if (isOlderServer) {
      const result = await createOnOlderServer({ environmentId, input: { threadId } });
      if (result._tag === "Success") setUrl(result.value.url);
      else if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(gt`Could not create a guest link.`, atomCommandFailureMessage(result, m));
      }
    } else {
      setUrl((await run({ type: "thread.link.create", threadId }))?.url ?? null);
    }
    setBusy(false);
  };
  return (
    <>
      <ListSection
        footer={
          denial ??
          gt`The first browser that opens it can read this thread. It ends after 24 hours.`
        }
      >
        <ListActionRow
          icon="link"
          label={gt`Create anonymous link`}
          disabled={denial !== null || (isOlderServer && (hasLink || !isLoaded))}
          loading={busy}
          onPress={() => void create()}
        />
      </ListSection>
      {url === null || !hasLink ? null : (
        <ListSection separated title={gt`Anonymous link`}>
          <SendLinkRows url={url} />
        </ListSection>
      )}
    </>
  );
}

/** Opens to what the owner can do about this one person or link. */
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
  const now = useNowMinuteMs();
  const run = useMultiplayerAction(threadRef.environmentId);
  const { remove, busy: removing } = useRemoveAccess(threadRef);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [isLocalOnly, setLocalOnly] = useState(false);
  const hasLink =
    person.endedBy === "thread.access.remove" && (person.kind === "invited" || !person.opened);
  const row = {
    leading: <MemberAvatar name={person.name} />,
    label: person.name,
    description: [
      person.email,
      person.unverifiedName === undefined
        ? undefined
        : gt`Calls themselves ${{ name: person.unverifiedName }}, not verified.`,
      threadPersonStatus(person, now, m),
    ]
      .filter(Boolean)
      .join("\n"),
  };
  if (!canShare) return <ListRowLayout {...row} />;
  const withLink = async (use: (url: string) => void) => {
    setBusy(true);
    const result = await run({ type: "thread.access.link", id: person.id });
    setBusy(false);
    if (result?.token !== undefined) {
      const address = readInviteAddress(threadRef.environmentId);
      setLocalOnly(address.isLocalOnly);
      use(buildThreadInviteUrl(address.url, result.token));
    } else if (result?.url !== undefined) use(result.url);
  };
  return (
    <>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={[row.label, row.description].join(", ")}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="bg-grouped-card"
      >
        <ListRowLayout
          {...row}
          accessory={
            <SymbolView
              name={open ? "chevron.up" : "chevron.down"}
              size={14}
              tintColorClassName="accent-chevron"
              type="monochrome"
            />
          }
        />
      </RowPressable>
      {open && hasLink ? (
        <>
          <ListActionRow
            icon="doc.on.doc"
            label={gt`Copy link`}
            disabled={busy}
            onPress={() =>
              void withLink((url) => copyTextWithHaptic(url, { target: "thread link" }))
            }
          />
          <ListActionRow
            icon="square.and.arrow.up"
            label={gt({ context: "verb, opens the system share sheet" })`Share link`}
            disabled={busy}
            onPress={() =>
              void withLink((url) => {
                // Android ignores `url`. The rejection is dropped: it could repeat the link.
                Share.share(Platform.OS === "ios" ? { url } : { message: url }).catch(
                  () => undefined,
                );
              })
            }
          />
          {isLocalOnly ? <LocalOnly /> : null}
        </>
      ) : null}
      {open ? (
        <ListActionRow
          icon="xmark.circle"
          tone="danger"
          label={gt({ context: "verb, remove a person" })`Remove`}
          loading={removing}
          onPress={() => void remove(person)}
        />
      ) : null}
    </>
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
  const label = useSavedEnvironmentLabels().get(threadRef.environmentId) ?? gt`this environment`;
  return (
    <ListSection
      separated
      title={gt`Everyone in ${{ environment: label }}`}
      footer={gt`They can read every thread here. Manage who belongs under People in Settings.`}
    >
      {commons.people.members
        .filter((member) => !member.removed)
        .map((member) => (
          <ListRowLayout
            key={member.id}
            leading={<MemberAvatar name={member.name} />}
            label={member.name}
            {...(member.id === commons.people.me
              ? { detail: gt({ context: "marks yourself in a list of people" })`You` }
              : {})}
          />
        ))}
    </ListSection>
  );
}
