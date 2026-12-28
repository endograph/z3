import { useAtomValue } from "@effect/atom-react";
import type { MultiplayerState, ThreadAccess } from "@t3tools/client-runtime/state/multiplayer";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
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
import { msg } from "gt-i18n";
import { useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { readInviteAddress, useIsFollowing, useThreadPeople } from "../../state/threadSharing.ts";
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
const SHOWN_CONTACTS = 3;

/** apps/mobile's ShareThreadSheet: who can open one thread, and the ways to let someone in. */
export function ShareThreadScreen() {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, threadId } = useRoute().params as DetailRoutes["ShareThread"];
  const [threadRef] = useState<ScopedThreadRef>(() => ({ environmentId, threadId }));
  const { access, commons, people } = useThreadPeople(threadRef);
  // An older server lets this app make a link without saying so.
  const canShare = access?.canShare ?? commons === null;
  const invited = people.filter(({ kind }) => kind !== "member");
  const isFollowing = useIsFollowing(threadRef);
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheetSolid }}>
      <NavigationBar title={{ text: m(msg("Share thread")) }} />
      <ScrollPage
        gap={24}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
        background={theme.sheetSolid}
      >
        <Note key="about">{canShare ? m(INVITED_CAN) : m(msg("Who can open this thread."))}</Note>
        {canShare && access !== null ? (
          <InvitePerson
            key="invite"
            threadRef={threadRef}
            access={access}
            people={people}
            isFollowing={isFollowing}
          />
        ) : null}
        {canShare || invited.length > 0 ? (
          <GroupedSection key="invited" separated title={m(msg("Invited to this thread"))}>
            {invited.length === 0 ? (
              <GroupedRow title={m(msg("Nobody yet."))} disabled />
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
          </GroupedSection>
        ) : null}
        {isFollowing && hasLiveLink(people) ? (
          <Warning key="live-link">{m(LIVE_LINK_WARNING)}</Warning>
        ) : null}
        {canShare ? (
          <CreateLink
            key="link"
            threadRef={threadRef}
            isOlderServer={access === null}
            hasLink={hasLiveLink(people)}
          />
        ) : null}
        {commons === null ? null : (
          <Everyone key="everyone" threadRef={threadRef} commons={commons} />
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

function LocalOnly() {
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

function CopyLinkRow(props: { readonly disabled?: boolean; readonly onPress: () => void }) {
  return <GroupedRow icon="doc.on.doc" title={useMessages()(msg("Copy link"))} {...props} />;
}

function ShareLinkRow(props: { readonly disabled?: boolean; readonly onPress: () => void }) {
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
  const theme = useTheme();
  const m = useMessages();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  // Remounts the uncontrolled fields when a known person or a finished invitation fills them.
  const [fieldsKey, setFieldsKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<(ThreadInviteContact & { token: string }) | null>(null);
  const typed = typedContact(name.slice(0, NAME_MAX_LENGTH), email);
  if (!access.canInvite) {
    return (
      <GroupedSection
        title={m(msg("Invite someone"))}
        footer={m(msg("Inviting by email is not set up on this machine."))}
      >
        {null}
      </GroupedSection>
    );
  }
  const contacts = matchingContacts(
    access.contacts.filter((contact) => !people.some((person) => person.email === contact.email)),
    email,
  ).slice(0, SHOWN_CONTACTS);
  const fill = (contact: ThreadInviteContact) => {
    setEmail(contact.email);
    setName(contact.name);
    setFieldsKey((key) => key + 1);
  };
  const invite = async () => {
    if (typed === null || busy) return;
    setBusy(true);
    const result = await runMultiplayerAction(threadRef.environmentId, {
      type: "thread.invite",
      threadId: threadRef.threadId,
      ...typed,
    });
    setBusy(false);
    if (result?.token === undefined) return;
    setCreated({ ...typed, token: result.token });
    fill({ name: "", email: "" });
  };
  const address = created === null ? null : readInviteAddress(threadRef.environmentId);
  const url =
    created === null || address === null ? null : buildThreadInviteUrl(address.url, created.token);
  return (
    <View layout={{ gap: 24 }}>
      <GroupedSection separated title={m(msg("Invite someone"))}>
        <FieldRow
          key={`email:${fieldsKey}`}
          label={m(msg("Email"))}
          defaultValue={email}
          verbatim
          disabled={busy}
          onChange={setEmail}
        />
        {contacts.map((contact) => (
          <GroupedRow
            key={contact.email}
            icon="person"
            title={contact.name}
            subtitle={contact.email}
            disabled={busy}
            onPress={() => fill(contact)}
          />
        ))}
        <FieldRow
          key={`name:${fieldsKey}`}
          label={m(msg("Name"))}
          defaultValue={name}
          disabled={busy}
          onChange={setName}
        />
        <GroupedRow
          key="invite"
          icon="person.badge.plus"
          tint={theme.primaryText}
          title={m(msg({ context: "verb, let a person into this thread" })`Invite`)}
          disabled={typed === null || busy}
          onPress={() => void invite()}
        />
      </GroupedSection>
      {isFollowing ? <Warning>{m(FOLLOWS_WARNING)}</Warning> : null}
      {created === null || url === null ? null : (
        <GroupedSection
          separated
          title={m(msg`Link for ${{ name: created.name }}`)}
          footer={m(
            msg`Send this link to ${{ name: created.name }}. Only they can use it, by signing in with ${{ email: created.email }}.`,
          )}
        >
          <CopyLinkRow onPress={() => copyText(url)} />
          <ShareLinkRow onPress={() => shareUrl(url)} />
        </GroupedSection>
      )}
      {address?.isLocalOnly === true ? <LocalOnly /> : null}
    </View>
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
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setUrl(null);
    if (isOlderServer) {
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.createGuestShare,
        { environmentId, input: { threadId } },
        { reportFailure: false },
      );
      if (result._tag === "Success") setUrl(result.value.url);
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
      setUrl(result?.url ?? null);
    }
    setBusy(false);
  };
  return (
    <View layout={{ gap: 24 }}>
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
      {url === null || !hasLink ? null : (
        <GroupedSection separated title={m(msg("Anonymous link"))}>
          <CopyLinkRow onPress={() => copyText(url)} />
          <ShareLinkRow onPress={() => shareUrl(url)} />
        </GroupedSection>
      )}
    </View>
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
          <CopyLinkRow disabled={busy} onPress={() => void withLink(copyText)} />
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

/** Who works in the commons, which its owner decides in another app. */
function Everyone({
  threadRef,
  commons,
}: {
  readonly threadRef: ScopedThreadRef;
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
