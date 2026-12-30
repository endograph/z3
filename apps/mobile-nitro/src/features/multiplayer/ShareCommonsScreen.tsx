import { useAtomValue } from "@effect/atom-react";
import {
  type AddedPeople,
  addedPeople,
  addPeople,
  addPeopleLabel,
  afterAdding,
  alreadyHere,
  BETA_LIST_NOTE,
  confirmInvites,
  dropInvitee,
  hasInvites,
  hasKeysForOne,
  type Invitee,
  KEYS_FOR_ONE,
  knownEmails,
  MEMBER_NAME_MAX_LENGTH,
  memberStatus,
  NO_EMAIL_INVITES,
  NO_INVITES,
  notAnEmail,
  renameInvitee,
  typeInvites,
  whoCanJoin,
} from "@t3tools/client-runtime/commons-share";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import {
  isMemberLinkUsed,
  isSignInLink,
  listedMembers,
  memberActions,
  newMemberLink,
  type NewMemberLink,
} from "@t3tools/client-runtime/member-people";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Member, MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { type ReactNode, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { readInviteAddress } from "../../state/threadSharing.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, copyText, dismissKeyboard, shareUrl } from "../../ui/uikit.ts";
import { useBetaSignIn } from "../connection/BetaGate.tsx";
import { FieldRow, Note, ToggleRow } from "../settings/controls.tsx";
import { PairingQrCode } from "../settings/PairingLinkDetails.tsx";
import { CopyLinkRow, LocalOnly, ShareLinkRow } from "./ShareThreadScreen.tsx";
import { runMultiplayerAction } from "./useMultiplayerAction.ts";

function useCommons(environmentId: EnvironmentId) {
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  return {
    people: useAtomValue(multiplayerEnvironment.stateAtom(environmentId))?.people ?? null,
    access: useAtomValue(multiplayerEnvironment.accessAtom(environmentId)),
    label: presentation?.entry.target.label ?? "",
    connected: presentation?.connection.phase === "connected",
  };
}

function SharePage(props: {
  readonly bar: ReactNode;
  readonly lazy?: boolean;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheetSolid }}>
      {props.bar}
      <ScrollPage
        lazy={props.lazy === true}
        gap={24}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
        background={theme.sheetSolid}
      >
        {props.children}
      </ScrollPage>
    </View>
  );
}

/** apps/mobile's ShareCommonsSheet: who is in a commons, and the link to send them. */
export function ShareCommonsScreen() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId } = useRoute().params as DetailRoutes["ShareCommons"];
  const { people, access, label, connected } = useCommons(environmentId);
  const byEmail = access?.canInvite === true;
  return (
    <SharePage bar={<NavigationBar title={{ text: m(msg`Share ${{ environment: label }}`) }} />}>
      {people === null ? (
        <Note>{m(msg("Connect to a commons to see its people."))}</Note>
      ) : (
        <>
          {people.canManage ? (
            <GroupedSection
              separated
              problem={
                access?.emailOriginMissing
                  ? m(msg("Set T3CODE_EMAIL_ORIGINS on the server to enable email sign-in."))
                  : undefined
              }
              {...(access === null || byEmail || access.emailOriginMissing
                ? {}
                : { footer: m(NO_EMAIL_INVITES) })}
            >
              {byEmail ? (
                <GroupedRow
                  icon="person.badge.plus"
                  title={m(msg("Add people by email"))}
                  chevron
                  disabled={!connected}
                  onPress={() =>
                    navigation.push("AddToCommons", { environmentId, withoutEmail: false })
                  }
                />
              ) : null}
              <GroupedRow
                icon="link"
                title={m(msg("Invite someone without an email"))}
                chevron
                disabled={!connected}
                onPress={() =>
                  navigation.push("AddToCommons", { environmentId, withoutEmail: true })
                }
              />
            </GroupedSection>
          ) : null}
          <CommonsLink environmentId={environmentId} people={people} byEmail={byEmail} />
          <GroupedSection separated title={m(msg("People with access"))}>
            {listedMembers(people).map((member) => (
              <MemberRow
                key={member.id}
                environmentId={environmentId}
                people={people}
                member={member}
                connected={connected}
              />
            ))}
          </GroupedSection>
        </>
      )}
    </SharePage>
  );
}

/** The commons's own link, which only opens sign-in, so it stays here after someone used it. */
function CommonsLink({
  environmentId,
  people,
  byEmail,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly byEmail: boolean;
}) {
  const m = useMessages();
  const address = readInviteAddress(environmentId);
  const url = memberPairingUrl(address.url, "");
  return (
    <View layout={{ gap: 12 }}>
      <GroupedSection
        separated
        title={m(msg("Who can join"))}
        footer={m(whoCanJoin(people.canManage, byEmail))}
      >
        <CopyLinkRow kind="join" onPress={() => copyText(url)} />
        <ShareLinkRow onPress={() => shareUrl(url)} />
      </GroupedSection>
      {address.isLocalOnly ? <LocalOnly /> : null}
    </View>
  );
}

/** A link just made for someone, until they used it. */
export function MemberLink({
  environmentId,
  link,
  hidesCode = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: NewMemberLink;
  /** Among several links, their codes would be easy to mix up. */
  readonly hidesCode?: boolean;
}) {
  const m = useMessages();
  const url = memberPairingUrl(readInviteAddress(environmentId).url, link.token);
  return (
    <View layout={{ gap: 12 }}>
      {hidesCode ? null : (
        <View layout={{ alignItems: "center" }}>
          <PairingQrCode url={url} />
        </View>
      )}
      <GroupedSection
        separated
        title={m(msg`Link for ${{ name: link.name }}`)}
        footer={
          isSignInLink(link.token)
            ? m(msg("Sign in with the invited email or public key."))
            : m(msg("It pairs one device, once. Send it to that person only."))
        }
      >
        <CopyLinkRow kind="invitation" onPress={() => copyText(url)} />
        <ShareLinkRow onPress={() => shareUrl(url)} />
      </GroupedSection>
    </View>
  );
}

/** Opens to what this person may do about someone, themselves included. */
function MemberRow({
  environmentId,
  people,
  member,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly member: Member;
  readonly connected: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { isMe, canLinkDevice, canRemove } = memberActions(people, member);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const disabled = busy || !connected;
  const createLink = async () => {
    setBusy(true);
    const action = { type: "device.link", memberId: member.id } as const;
    const result = await runMultiplayerAction(environmentId, action);
    setBusy(false);
    if (result) setLink(newMemberLink(people, member.name, action, result));
  };
  const remove = async () => {
    const confirmed = await confirmAlert({
      title: m(msg`Remove ${{ name: member.name }}?`),
      message: m(
        msg(
          "Their devices are signed out, their agents stop, and their coding agent accounts are signed out here. Their messages stay, and so do other logins they added.",
        ),
      ),
      confirmTitle: m(msg({ context: "verb, remove a person" })`Remove`),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    await runMultiplayerAction(environmentId, { type: "member.remove", memberId: member.id });
    setBusy(false);
  };
  return (
    <View>
      <GroupedRow
        icon="person"
        title={member.name}
        subtitleLines={0}
        subtitle={[member.email, memberStatus(member, m)].filter(Boolean).join(" · ")}
        {...(isMe
          ? { detail: m(msg({ context: "marks yourself in a list of people" })`You`) }
          : {})}
        {...(canLinkDevice
          ? {
              accessory: (
                <Icon name={open ? "chevron.up" : "chevron.down"} size={14} color={theme.chevron} />
              ),
              onPress: () => setOpen(!open),
            }
          : {})}
      />
      {open && canLinkDevice ? (
        <GroupedRow
          icon="link"
          title={member.devices === 0 ? m(msg("New link")) : m(msg("Add a device"))}
          disabled={disabled}
          onPress={() => void createLink()}
        />
      ) : null}
      {open && link !== null && !isMemberLinkUsed(people, link) ? (
        <View layout={{ paddingTop: 12, paddingBottom: 12 }}>
          <MemberLink key={link.token} environmentId={environmentId} link={link} />
        </View>
      ) : null}
      {open && canRemove ? (
        <GroupedRow
          icon="xmark.circle"
          tint={theme.danger}
          title={m(msg({ context: "verb, remove a person" })`Remove`)}
          disabled={disabled}
          onPress={() => void remove()}
        />
      ) : null}
    </View>
  );
}

/** The step that adds people, by email or with a one-time link. */
export function AddToCommonsScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, withoutEmail } = useRoute().params as DetailRoutes["AddToCommons"];
  const { people, access, connected } = useCommons(environmentId);
  const betaApplies = useBetaSignIn().status === "signed-in";
  const byEmail = !withoutEmail;
  const [draft, setDraft] = useState(NO_INVITES);
  // The field keeps its own text, so a new key is what puts other text in it.
  const [fieldKey, setFieldKey] = useState(0);
  const [name, setName] = useState("");
  const [oneTimeLink, setOneTimeLink] = useState(false);
  const [showsOptions, setShowsOptions] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<AddedPeople | null>(null);
  const [links, setLinks] = useState<ReadonlyArray<NewMemberLink>>([]);
  const [done, setDone] = useState(false);
  const title = { text: m(msg("Add people")) };
  if (people === null || !people.canManage) {
    return (
      <SharePage bar={<NavigationBar title={title} />}>
        <Note>
          {people === null
            ? m(msg("Connect to a commons to see its people."))
            : m(msg("Only the owner can change this."))}
        </Note>
      </SharePage>
    );
  }
  const known = knownEmails(people, access?.contacts);
  const enter = (text: string) => {
    setDraft((before) => typeInvites(before, text, known));
    setAdded(null);
  };
  const add = async (invitees: ReadonlyArray<Invitee>) => {
    dismissKeyboard();
    setAdding(true);
    const result = await addPeople(
      invitees,
      { keys: draft.keys, oneTimeLink: oneTimeLink || (!byEmail && draft.keys.trim() === "") },
      people,
      async (action) => {
        let refused = mNow(msg("Try again."));
        const answer = await runMultiplayerAction(environmentId, action, (reason) => {
          refused = reason;
        });
        return answer ?? { refused };
      },
      mNow,
    );
    setAdding(false);
    if (result.names.length > 0) setAdded(result);
    setLinks((before) => [...before, ...result.links]);
    // What failed would be lost with the page.
    if (result.failed.length > 0 && !navigation.isFocused()) {
      alert(
        mNow(msg("That did not work")),
        result.failed
          .map((person) => `${person.email || person.name}: ${person.problem}`)
          .join("\n"),
      );
    }
    return result;
  };
  const submit = async () => {
    if (adding) return;
    if (!byEmail) {
      const { failed } = await add([{ email: "", name, suggestedName: name }]);
      setProblem(failed[0]?.problem);
      setDone(failed.length === 0);
      return;
    }
    const next = confirmInvites(draft, known);
    setDraft(next.draft);
    setFieldKey((key) => key + 1);
    if (!next.ready) return;
    const left = afterAdding(next.draft, await add(next.draft.people));
    setDraft(left);
    setDone(!hasInvites(left));
  };
  const problems = [
    ...(draft.invalid.length > 0 ? [notAnEmail(draft.invalid, m)] : []),
    ...(hasKeysForOne(draft) ? [m(KEYS_FOR_ONE)] : []),
  ];
  const isNext = byEmail && draft.people.length === 0;
  const count = byEmail ? draft.people.length : 1;
  const openLinks = links.filter((link) => !isMemberLinkUsed(people, link));
  const result =
    added === null && openLinks.length === 0 ? null : (
      <View key="added" layout={{ gap: 24 }}>
        {added === null ? null : (
          <View layout={{ gap: 8 }}>
            <Text fontSize={20} fontWeight="semibold" color={theme.foreground} numberOfLines={0}>
              {addedPeople(added, m)}
            </Text>
            {betaApplies && byEmail ? <Note>{m(BETA_LIST_NOTE)}</Note> : null}
          </View>
        )}
        {added !== null && links.length === 0 ? (
          <CommonsLink environmentId={environmentId} people={people} byEmail={byEmail} />
        ) : null}
        {openLinks.length > 0 && readInviteAddress(environmentId).isLocalOnly ? (
          <LocalOnly />
        ) : null}
        {openLinks.map((link) => (
          <MemberLink
            key={link.token}
            environmentId={environmentId}
            link={link}
            hidesCode={openLinks.length > 1}
          />
        ))}
      </View>
    );
  if (done) {
    return (
      <SharePage key="result" bar={<NavigationBar title={title} />}>
        {result}
        <GroupedSection>
          <GroupedRow
            title={m(msg("Done"))}
            tint={theme.primaryText}
            onPress={() => navigation.goBack()}
          />
        </GroupedSection>
      </SharePage>
    );
  }
  return (
    <SharePage
      key="form"
      lazy
      bar={
        <NavigationBar
          title={title}
          confirm={{
            label: isNext
              ? m(msg({ context: "button, goes to the next step" })`Next`)
              : addPeopleLabel(count, m),
            forward: isNext,
            disabled:
              !connected ||
              (byEmail ? !hasInvites(draft) || hasKeysForOne(draft) : name.trim() === ""),
            busyLabel: adding ? m(msg("Adding…")) : undefined,
            onPress: () => void submit(),
          }}
        />
      }
    >
      {result}
      {byEmail ? (
        <GroupedSection
          key="emails"
          problem={problems.length > 0 ? problems.join("\n") : undefined}
          footer={[
            draft.here.length === 0 ? null : alreadyHere(draft.here, m),
            m(msg("Paste one address or a whole list.")),
          ]
            .filter(Boolean)
            .join("\n")}
        >
          <FieldRow
            key={fieldKey}
            placeholder={m(msg("name@example.com"))}
            defaultValue={draft.text}
            multiline
            verbatim
            autoFocus={draft.people.length === 0 || fieldKey > 0}
            disabled={adding}
            takesEdit={(_, text) => {
              if (typeInvites(draft, text, known).text === text) return false;
              // The field is replaced, which can't happen while it asks about the edit.
              setTimeout(() => {
                enter(text);
                setFieldKey((key) => key + 1);
              }, 0);
              return true;
            }}
            onChange={enter}
          />
        </GroupedSection>
      ) : (
        <GroupedSection key="name" problem={problem}>
          <FieldRow
            label={m(msg("Name"))}
            defaultValue={name}
            autoFocus
            disabled={adding}
            onChange={(text) => setName(text.slice(0, MEMBER_NAME_MAX_LENGTH))}
          />
        </GroupedSection>
      )}
      {byEmail && draft.people.length > 0 ? (
        <GroupedSection key="names" separated title={m(msg("Check their names"))}>
          {draft.people.map((person) => (
            <View key={person.email}>
              <FieldRow
                placeholder={person.suggestedName}
                defaultValue={person.name}
                disabled={adding}
                onChange={(text) =>
                  setDraft((before) =>
                    renameInvitee(before, person.email, text.slice(0, MEMBER_NAME_MAX_LENGTH)),
                  )
                }
                onRemove={() => setDraft((before) => dropInvitee(before, person.email))}
              />
              <View layout={{ paddingLeft: 14, paddingRight: 14, paddingBottom: 10, gap: 4 }}>
                <Note>{person.email}</Note>
                {person.problem === undefined ? null : <Note tone="danger">{person.problem}</Note>}
              </View>
            </View>
          ))}
        </GroupedSection>
      ) : null}
      <GroupedSection
        key="options"
        footer={m(
          msg(
            "A commons is a separate machine you share with people who were invited. Everyone in it can see and change everything there. Each person signs in to their own coding agents. All other logins saved there, such as GitHub, are for everyone.",
          ),
        )}
      >
        <GroupedRow
          icon={showsOptions ? "chevron.up" : "chevron.down"}
          title={showsOptions ? m(msg("Less options")) : m(msg("More options"))}
          onPress={() => setShowsOptions(!showsOptions)}
        />
        {showsOptions && (count <= 1 || draft.keys !== "") ? (
          <FieldRow
            // The field keeps its own text, and a person who leaves takes their keys along.
            key={draft.people[0]?.email ?? ""}
            label={m(msg("Public keys"))}
            placeholder={m(msg("Optional"))}
            defaultValue={draft.keys}
            verbatim
            disabled={adding}
            onChange={(keys) => setDraft((before) => ({ ...before, keys }))}
          />
        ) : null}
        {showsOptions && (byEmail || draft.keys.trim() !== "") ? (
          <ToggleRow
            title={m(msg("Also require a one-time invite link"))}
            value={oneTimeLink}
            disabled={adding}
            onChange={setOneTimeLink}
          />
        ) : null}
      </GroupedSection>
    </SharePage>
  );
}
