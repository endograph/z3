import { useAtomValue } from "@effect/atom-react";
import type { MultiplayerState, ThreadAccess } from "@t3tools/client-runtime/state/multiplayer";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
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
import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute, useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { readInviteAddress, useIsFollowing, useThreadPeople } from "../../state/threadSharing.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, copyText, shareUrl } from "../../ui/uikit.ts";
import { FieldRow, Note } from "../settings/controls.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { runMultiplayerAction, useRemoveAccess } from "./useMultiplayerAction.ts";

const NAME_MAX_LENGTH = 40;
interface CreationProps {
  readonly busy: boolean;
  readonly runCreation: ReturnType<typeof createThreadLinkRunner>;
  readonly onCreated: (link: CreatedThreadLink) => void;
}

/** apps/mobile's ShareThreadSheet: who can open one thread, and the ways to let someone in. */
export function ShareThreadScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const inviting = useRoute().name === "InviteToThread";
  const { environmentId, threadId } = useRoute().params as DetailRoutes["ShareThread"];
  const [threadRef] = useState<ScopedThreadRef>(() => ({ environmentId, threadId }));
  const { access, commons, people } = useThreadPeople(threadRef);
  const { canShare, emailInvite, showEmailNote } = threadInviteOptions(access, commons);
  const [created, setCreated] = useState<CreatedThreadLink | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [runCreation] = useState(() => createThreadLinkRunner(setPending));
  const creation = {
    busy: pending !== null,
    runCreation,
    onCreated: setCreated,
  };
  const link = canShare ? created : null;
  const invited = people.filter(({ kind }) => kind !== "member");
  const isFollowing = useIsFollowing(threadRef);
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheetSolid }}>
      <NavigationBar
        title={{ text: inviting && !link ? m(msg("Invite someone")) : m(msg("Share thread")) }}
      />
      <ScrollPage
        key={link ? "result" : "overview"}
        lazy={inviting && !link}
        gap={24}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
        background={theme.sheetSolid}
      >
        {link ? (
          <>
            <View layout={{ gap: 12 }}>
              <Text fontSize={20} fontWeight="semibold" color={theme.foreground} numberOfLines={0}>
                {link.recipient
                  ? m(msg`Link for ${{ name: link.recipient.name }}`)
                  : m(msg("Anonymous link"))}
              </Text>
              <Button
                tone="primary"
                fullWidth
                icon="square.and.arrow.up"
                label={m(msg({ context: "verb, opens the system share sheet" })`Share link`)}
                onPress={() => shareUrl(link.url)}
              />
              <Button
                fullWidth
                icon="doc.on.doc"
                label={
                  link.recipient ? m(msg("Copy invitation link")) : m(msg("Copy anonymous link"))
                }
                onPress={() => copyText(link.url)}
              />
              <Note>
                {link.recipient
                  ? m(
                      msg`Send this link to ${{ name: link.recipient.name }}. Only they can use it, by signing in with ${{ email: link.recipient.email }}.`,
                    )
                  : m(
                      msg(
                        "The first browser that opens it can read this thread. It ends after 24 hours.",
                      ),
                    )}
              </Note>
            </View>
            {link.isLocalOnly ? <LocalOnly /> : null}
            {isFollowing && !link.recipient ? <Warning>{m(LIVE_LINK_WARNING)}</Warning> : null}
            <GroupedSection>
              <GroupedRow
                title={m(msg("Done"))}
                tint={theme.primaryText}
                onPress={() => (inviting ? navigation.goBack() : setCreated(null))}
              />
            </GroupedSection>
          </>
        ) : inviting && canShare && access !== null ? (
          <InvitePerson
            {...creation}
            key="invite"
            threadRef={threadRef}
            access={access}
            people={people}
            isFollowing={isFollowing}
          />
        ) : (
          <>
            {!canShare && commons === null && invited.length === 0 ? (
              <Note>{m(msg("Nobody yet."))}</Note>
            ) : null}
            {emailInvite !== null ? (
              <GroupedSection
                footer={emailInvite.canInvite ? undefined : m(EMAIL_INVITES_UNAVAILABLE)}
              >
                <GroupedRow
                  icon="person.badge.plus"
                  title={m(msg("Invite someone"))}
                  chevron
                  disabled={!emailInvite.canInvite || creation.busy}
                  onPress={() => navigation.push("InviteToThread", threadRef)}
                />
              </GroupedSection>
            ) : null}
            {commons === null ? null : (
              <Everyone
                threadRef={threadRef}
                commons={commons}
                showEmailNote={showEmailNote}
                busy={creation.busy}
                onInvite={() => navigation.replace("ShareCommons", { environmentId })}
              />
            )}
            {canShare ? (
              <CreateLink
                {...creation}
                key="link"
                threadRef={threadRef}
                isOlderServer={access === null}
                hasLink={hasLiveLink(people)}
              />
            ) : null}
            {invited.length > 0 ? (
              <GroupedSection separated title={m(msg("Invited to this thread"))}>
                {invited.map((person) => (
                  <InvitedRow
                    key={person.id}
                    threadRef={threadRef}
                    person={person}
                    canShare={canShare}
                  />
                ))}
              </GroupedSection>
            ) : null}
            {isFollowing && hasLiveLink(people) ? (
              <Warning key="live-link">{m(LIVE_LINK_WARNING)}</Warning>
            ) : null}
            {canShare ? (
              <Note>
                {m(
                  msg(
                    "Guests can read everything, including command output. They can’t send messages.",
                  ),
                )}
              </Note>
            ) : null}
          </>
        )}
      </ScrollPage>
    </View>
  );
}

function Warning(props: { readonly children: string }) {
  const theme = useTheme();
  return (
    <Text
      fontSize={14}
      color={theme.warningForeground}
      numberOfLines={0}
      layout={{ paddingLeft: 16, paddingRight: 16 }}
    >
      {props.children}
    </Text>
  );
}

export function LocalOnly() {
  const m = useMessages();
  return (
    <Warning>
      {m(
        msg(
          "Other people may not reach this link. To let them in, turn on network access or T3 Connect on the computer, in Settings under Environments.",
        ),
      )}
    </Warning>
  );
}

const COPY_LINK_LABELS = {
  /** The one link everyone uses to join a commons. */
  join: msg("Copy join link"),
  invitation: msg("Copy invitation link"),
  anonymous: msg("Copy anonymous link"),
};

/** Named after what the link does, unlike a plain "Copy link", which lets nobody in. */
export function CopyLinkRow({
  kind,
  ...props
}: {
  readonly kind: keyof typeof COPY_LINK_LABELS;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return <GroupedRow icon="doc.on.doc" title={useMessages()(COPY_LINK_LABELS[kind])} {...props} />;
}

export function ShareLinkRow(props: { readonly disabled?: boolean; readonly onPress: () => void }) {
  const m = useMessages();
  return (
    <GroupedRow
      icon="square.and.arrow.up"
      title={m(msg({ context: "verb, opens the system share sheet" })`Share link`)}
      {...props}
    />
  );
}

function InvitePerson({
  busy,
  runCreation,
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
  const theme = useTheme();
  const m = useMessages();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const typed = typedContact(name.slice(0, NAME_MAX_LENGTH), email);
  if (!access.canInvite) {
    return (
      <GroupedSection title={m(msg("New person"))} footer={m(EMAIL_INVITES_UNAVAILABLE)}>
        {null}
      </GroupedSection>
    );
  }
  const contacts = suggestedInvitees(access.contacts, people, email);
  const invite = (contact: ThreadInviteContact | null) => {
    if (contact === null) return;
    return runCreation(contact.email, async () => {
      const result = await runMultiplayerAction(threadRef.environmentId, {
        type: "thread.invite",
        threadId: threadRef.threadId,
        ...contact,
      });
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
    <View layout={{ gap: 24 }}>
      {contacts.length > 0 ? (
        <GroupedSection separated title={m(msg("Create a link for"))}>
          {contacts.map((contact) => (
            <GroupedRow
              key={contact.email}
              icon="person"
              title={contact.name}
              subtitle={contact.email}
              disabled={busy}
              onPress={() => void invite(contact)}
            />
          ))}
        </GroupedSection>
      ) : null}
      <GroupedSection
        separated
        title={m(msg("New person"))}
        footer={m(msg("Send the link yourself. No email is sent."))}
      >
        <FieldRow
          label={m(msg("Email"))}
          defaultValue={email}
          verbatim
          disabled={busy}
          onChange={setEmail}
        />
        <FieldRow label={m(msg("Name"))} defaultValue={name} disabled={busy} onChange={setName} />
        <GroupedRow
          key="invite"
          icon="person.badge.plus"
          tint={theme.primaryText}
          title={m(msg("Create link"))}
          disabled={typed === null || busy}
          onPress={() => void invite(typed)}
        />
      </GroupedSection>
      {isFollowing ? <Warning>{m(FOLLOWS_WARNING)}</Warning> : null}
    </View>
  );
}

function CreateLink({
  busy,
  runCreation,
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
  const theme = useTheme();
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
  const create = () =>
    runCreation("anonymous", async () => {
      if (isOlderServer) {
        const result = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.createGuestShare,
          { environmentId, input: { threadId } },
          { reportFailure: false },
        );
        if (result._tag === "Success") onCreated({ url: result.value.url });
        else if (!isAtomCommandInterrupted(result)) {
          alert(
            mNow(msg("Could not create a guest link.")),
            atomCommandFailureMessage(result, mNow) ?? "",
          );
        }
      } else {
        const result = await runMultiplayerAction(environmentId, {
          type: "thread.link.create",
          threadId,
        });
        if (result?.url) onCreated({ url: result.url });
      }
    });
  return (
    <GroupedSection
      footer={
        denial ??
        m(msg("The first browser that opens it can read this thread. It ends after 24 hours."))
      }
    >
      <GroupedRow
        icon="link"
        tint={theme.primaryText}
        title={m(msg("Create anonymous link"))}
        disabled={denial !== null || busy || (isOlderServer && (hasLink || !isLoaded))}
        onPress={() => void create()}
      />
    </GroupedSection>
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
  const theme = useTheme();
  const m = useMessages();
  const now = useNowMinuteMs();
  const { remove, busy: removing } = useRemoveAccess(threadRef);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [isLocalOnly, setLocalOnly] = useState(false);
  const hasLink =
    person.endedBy === "thread.access.remove" && (person.kind === "invited" || !person.opened);
  const withLink = async (use: (url: string) => void) => {
    setBusy(true);
    const result = await runMultiplayerAction(threadRef.environmentId, {
      type: "thread.access.link",
      id: person.id,
    });
    setBusy(false);
    if (result?.token !== undefined) {
      const address = readInviteAddress(threadRef.environmentId);
      setLocalOnly(address.isLocalOnly);
      use(buildThreadInviteUrl(address.url, result.token));
    } else if (result?.url !== undefined) use(result.url);
  };
  return (
    <View>
      <GroupedRow
        icon={person.kind === "link" ? "link" : "person"}
        title={person.name}
        subtitleLines={0}
        subtitle={[
          person.email,
          person.unverifiedName === undefined
            ? undefined
            : m(msg`Calls themselves ${{ name: person.unverifiedName }}, not verified.`),
          threadPersonStatus(person, now, m),
        ]
          .filter(Boolean)
          .join("\n")}
        {...(canShare
          ? {
              accessory: (
                <Icon name={open ? "chevron.up" : "chevron.down"} size={14} color={theme.chevron} />
              ),
              onPress: () => setOpen(!open),
            }
          : {})}
      />
      {open && canShare && hasLink ? (
        <>
          <CopyLinkRow
            kind={person.kind === "link" ? "anonymous" : "invitation"}
            disabled={busy}
            onPress={() => void withLink(copyText)}
          />
          <ShareLinkRow disabled={busy} onPress={() => void withLink(shareUrl)} />
          {isLocalOnly ? <LocalOnly /> : null}
        </>
      ) : null}
      {open && canShare ? (
        <GroupedRow
          icon="xmark.circle"
          tint={theme.danger}
          title={m(msg({ context: "verb, remove a person" })`Remove`)}
          disabled={removing}
          onPress={() => void remove(person)}
        />
      ) : null}
    </View>
  );
}

/** Who works in the commons, which its own Share page decides. */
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
  const m = useMessages();
  const environment =
    useAtomValue(environmentPresentations.presentationAtom(threadRef.environmentId))?.entry.target
      .label ?? m(msg("this environment"));
  return (
    <GroupedSection
      separated
      title={m(msg`Everyone in ${{ environment }}`)}
      footer={m(msg("They can read every thread here."))}
    >
      {commons.people.canManage ? (
        <GroupedRow
          icon="person.badge.plus"
          title={m(INVITE_TO_COMMONS)}
          subtitle={showEmailNote ? m(EMAIL_INVITES_UNAVAILABLE) : undefined}
          subtitleLines={0}
          disabled={busy}
          chevron
          onPress={onInvite}
        />
      ) : null}
      {commons.people.members
        .filter((member) => !member.removed)
        .map((member) => (
          <GroupedRow
            key={member.id}
            icon="person"
            title={member.name}
            {...(member.id === commons.people.me
              ? { detail: m(msg({ context: "marks yourself in a list of people" })`You`) }
              : {})}
          />
        ))}
    </GroupedSection>
  );
}
