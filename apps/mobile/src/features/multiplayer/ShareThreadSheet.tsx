import { useAtomValue } from "@effect/atom-react";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import type { MultiplayerState, ThreadAccess } from "@t3tools/client-runtime/state/multiplayer";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  anonymousLinkDenial,
  EMAIL_INVITES_UNAVAILABLE,
  INVITE_TO_COMMONS,
  threadInviteOptions,
  FOLLOWS_WARNING,
  hasLiveLink,
  LIVE_LINK_WARNING,
  type CreatedThreadLink,
  createThreadLinkRunner,
  suggestedInvitees,
  type ThreadPerson,
  threadPersonStatus,
  typedContact,
} from "@t3tools/client-runtime/state/thread-access";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadInviteContact } from "@t3tools/contracts/multiplayer";
import { buildThreadInviteUrl } from "@t3tools/shared/remote";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { Platform, Share, View } from "react-native";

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
import { AppBar } from "../../components/ui/AppBar";
import { createV5StackNavigator } from "../../native/createV5StackNavigator";
import { useSheetStackOptions } from "../layout/nested-stacks";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { MemberAvatar } from "./MemberAvatar";
import { useMultiplayerAction } from "./useMultiplayer";
import { useRemoveAccess } from "./useRemoveAccess";

function shareLink(url: string) {
  Share.share(Platform.OS === "ios" ? { url } : { message: url }).catch(() => undefined);
}

const NAME_MAX_LENGTH = 40;
interface CreationProps {
  readonly busy: boolean;
  readonly pending: string | null;
  readonly runCreation: ReturnType<typeof createThreadLinkRunner>;
  readonly onCreated: (link: CreatedThreadLink) => void;
}

export function ShareThreadSheet({ route }: StaticScreenProps<ScopedThreadRef>) {
  const options = useSheetStackOptions();
  return (
    <Stack.Navigator initialRouteName="Access" screenOptions={options}>
      <Stack.Screen
        name="Access"
        component={SharePage}
        initialParams={route.params}
        options={{ headerBackVisible: false }}
      />
      <Stack.Screen name="Invite" component={SharePage} />
    </Stack.Navigator>
  );
}

type ShareRoutes = { Access: ScopedThreadRef; Invite: ScopedThreadRef };
const Stack = createV5StackNavigator<ShareRoutes>();

function SharePage({ route }: { route: { name: string; params: ScopedThreadRef } }) {
  const inviting = route.name === "Invite";
  const threadRef = route.params;
  const { environmentId } = threadRef;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation<NativeStackNavigationProp<ShareRoutes>>();
  const { access, commons, people } = useThreadPeople(threadRef);
  const { canShare, emailInvite, showEmailNote } = threadInviteOptions(access, commons);
  const [created, setCreated] = useState<CreatedThreadLink | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [runCreation] = useState(() => createThreadLinkRunner(setPending));
  const creation = {
    busy: pending !== null,
    pending,
    runCreation,
    onCreated: setCreated,
  };
  const link = canShare ? created : null;
  const invited = people.filter(({ kind }) => kind !== "member");
  const isFollowing = useAtomValue(
    followReach.rowsAtom(threadRef),
    (rows) => (rows?.follows.length ?? 0) > 0,
  );
  return (
    <FitSheet
      key={link ? "result" : "overview"}
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-6 px-5 pt-2"
      header={
        inviting ? (
          <AppBar
            title={link ? gt`Share thread` : gt`Invite someone`}
            onBack={() => navigation.goBack()}
          />
        ) : (
          <SheetHeader title={gt`Share thread`} onClose={() => navigation.goBack()} />
        )
      }
    >
      {link ? (
        <>
          <View className="gap-3">
            <Text className="text-xl font-t3-semibold text-foreground">
              {link.recipient ? gt`Link for ${{ name: link.recipient.name }}` : gt`Anonymous link`}
            </Text>
            <Button
              fullWidth
              tone="primary"
              icon="square.and.arrow.up"
              label={gt({ context: "verb, opens the system share sheet" })`Share link`}
              onPress={() => shareLink(link.url)}
            />
            <Button
              fullWidth
              icon="doc.on.doc"
              label={link.recipient ? gt`Copy invitation link` : gt`Copy anonymous link`}
              onPress={() => copyTextWithHaptic(link.url, { target: "thread link" })}
            />
            <Text textRole="footnote" className="px-2 text-foreground-muted">
              {link.recipient
                ? gt`Send this link to ${{ name: link.recipient.name }}. Only they can use it, by signing in with ${{ email: link.recipient.email }}.`
                : gt`The first browser that opens it can read this thread. It ends after 24 hours.`}
            </Text>
          </View>
          {link.isLocalOnly ? <LocalOnly /> : null}
          {isFollowing && !link.recipient ? (
            <Notice tone="warning" message={m(LIVE_LINK_WARNING)} />
          ) : null}
          <ListSection>
            <ListActionRow
              label={gt`Done`}
              onPress={() => (inviting ? navigation.goBack() : setCreated(null))}
            />
          </ListSection>
        </>
      ) : inviting && canShare && access !== null ? (
        <InvitePerson
          {...creation}
          threadRef={threadRef}
          access={access}
          people={people}
          isFollowing={isFollowing}
        />
      ) : (
        <>
          {!canShare && commons === null && invited.length === 0 ? (
            <Text className="px-4 py-4 text-foreground-muted">
              <T>Nobody yet.</T>
            </Text>
          ) : null}
          {emailInvite !== null ? (
            <ListSection footer={emailInvite.canInvite ? undefined : m(EMAIL_INVITES_UNAVAILABLE)}>
              <ListActionRow
                icon="person.badge.plus"
                label={gt`Invite someone`}
                disabled={!emailInvite.canInvite || creation.busy}
                onPress={() => navigation.push("Invite", threadRef)}
              />
            </ListSection>
          ) : null}
          {commons === null ? null : (
            <Everyone
              threadRef={threadRef}
              commons={commons}
              showEmailNote={showEmailNote}
              busy={creation.busy}
              onInvite={() =>
                navigation
                  .getParent()
                  ?.dispatch(StackActions.replace("ShareCommons", { environmentId }))
              }
            />
          )}
          {canShare ? (
            <CreateLink
              {...creation}
              threadRef={threadRef}
              isOlderServer={access === null}
              hasLink={hasLiveLink(people)}
            />
          ) : null}
          {invited.length > 0 ? (
            <ListSection separated title={gt`Invited to this thread`}>
              {invited.map((person) => (
                <InvitedRow
                  key={person.id}
                  threadRef={threadRef}
                  person={person}
                  canShare={canShare}
                />
              ))}
            </ListSection>
          ) : null}
          {isFollowing && hasLiveLink(people) ? (
            <Notice tone="warning" message={m(LIVE_LINK_WARNING)} />
          ) : null}
          {canShare ? (
            <Text
              textRole="footnote"
              className="px-2 text-foreground-muted"
            >{gt`Guests can read everything, including command output. They can’t send messages.`}</Text>
          ) : null}
        </>
      )}
    </FitSheet>
  );
}

export function LocalOnly() {
  const gt = useGT();
  return (
    <Notice
      tone="warning"
      message={gt`Other people may not reach this link. To let them in, turn on network access or T3 Connect on the computer, in Settings under Environments.`}
    />
  );
}

function InvitePerson({
  busy,
  runCreation,
  pending,
  onCreated,
  threadRef,
  access,
  people,
  isFollowing,
}: CreationProps & {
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
  const typed = typedContact(name, email);
  if (!access.canInvite) {
    return (
      <ListSection title={gt`Invite someone`}>
        <Text className="px-4 py-4 text-foreground-muted">{m(EMAIL_INVITES_UNAVAILABLE)}</Text>
      </ListSection>
    );
  }
  const contacts = suggestedInvitees(access.contacts, people, email);
  const invite = (contact: ThreadInviteContact | null) => {
    if (contact === null) return;
    return runCreation(contact.email, async () => {
      const result = await run({ type: "thread.invite", threadId: threadRef.threadId, ...contact });
      if (result?.token === undefined) return;
      const address = readInviteAddress(threadRef.environmentId);
      onCreated({
        recipient: contact,
        url: buildThreadInviteUrl(address.url, result.token),
        isLocalOnly: address.isLocalOnly,
      });
    });
  };
  return (
    <>
      {contacts.length > 0 ? (
        <ListSection separated title={gt`Create a link for`}>
          {contacts.map((contact) => (
            <ListActionRow
              key={contact.email}
              leading={<MemberAvatar name={contact.name} />}
              label={contact.name}
              description={contact.email}
              loading={pending === contact.email}
              disabled={busy}
              onPress={() => void invite(contact)}
            />
          ))}
        </ListSection>
      ) : null}
      <ListSection
        separated
        title={gt`New person`}
        footer={gt`Send the link yourself. No email is sent.`}
      >
        <ListInputRow
          label={gt`Email`}
          keyboard="email"
          value={email}
          onChangeText={setEmail}
          disabled={busy}
        />
        <ListInputRow
          label={gt`Name`}
          value={name}
          onChangeText={(next) => setName(next.slice(0, NAME_MAX_LENGTH))}
          disabled={busy}
          returnKeyType="done"
          onSubmit={() => void invite(typed)}
        />
        <ListActionRow
          icon="person.badge.plus"
          label={gt`Create link`}
          disabled={busy || typed === null}
          loading={pending !== null && pending === typed?.email}
          onPress={() => void invite(typed)}
        />
      </ListSection>
      {isFollowing ? <Notice tone="warning" message={m(FOLLOWS_WARNING)} /> : null}
    </>
  );
}

function CreateLink({
  busy,
  runCreation,
  pending,
  onCreated,
  threadRef,
  isOlderServer,
  hasLink,
}: CreationProps & {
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
  const run = useMultiplayerAction(environmentId);
  const createOnOlderServer = useAtomCommand(serverEnvironment.createGuestShare, {
    reportFailure: false,
  });
  const create = () =>
    runCreation("anonymous", async () => {
      if (isOlderServer) {
        const result = await createOnOlderServer({ environmentId, input: { threadId } });
        if (result._tag === "Success") onCreated({ url: result.value.url });
        else if (!isAtomCommandInterrupted(result)) {
          Dialog.alert(gt`Could not create a guest link.`, atomCommandFailureMessage(result, m));
        }
      } else {
        const result = await run({ type: "thread.link.create", threadId });
        if (result?.url) onCreated({ url: result.url });
      }
    });
  return (
    <ListSection
      footer={
        denial ?? gt`The first browser that opens it can read this thread. It ends after 24 hours.`
      }
    >
      <ListActionRow
        icon="link"
        label={gt`Create anonymous link`}
        disabled={busy || denial !== null || (isOlderServer && (hasLink || !isLoaded))}
        loading={pending === "anonymous"}
        onPress={() => void create()}
      />
    </ListSection>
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
            label={person.kind === "link" ? gt`Copy anonymous link` : gt`Copy invitation link`}
            disabled={busy}
            onPress={() =>
              void withLink((url) => copyTextWithHaptic(url, { target: "thread link" }))
            }
          />
          <ListActionRow
            icon="square.and.arrow.up"
            label={gt({ context: "verb, opens the system share sheet" })`Share link`}
            disabled={busy}
            onPress={() => void withLink(shareLink)}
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
  showEmailNote,
  onInvite,
  busy,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly showEmailNote: boolean;
  readonly onInvite: () => void;
  readonly busy: boolean;
  readonly commons: MultiplayerState;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = useSavedEnvironmentLabels().get(threadRef.environmentId) ?? gt`this environment`;
  return (
    <ListSection
      separated
      title={gt`Everyone in ${{ environment: label }}`}
      footer={gt`They can read every thread here. Manage who belongs under People in Settings.`}
    >
      {commons.people.canManage ? (
        <ListActionRow
          icon="person.badge.plus"
          label={m(INVITE_TO_COMMONS)}
          description={showEmailNote ? m(EMAIL_INVITES_UNAVAILABLE) : undefined}
          disabled={busy}
          onPress={onInvite}
        />
      ) : null}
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
