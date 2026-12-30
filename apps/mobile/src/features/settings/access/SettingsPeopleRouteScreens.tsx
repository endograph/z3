import {
  commonsAppDescription,
  disconnectAppWarning,
  memberLinkDescription,
  deviceSignOutWarning,
  deviceActivity,
  unlinkWarning,
} from "@t3tools/client-runtime/member-people";
import { useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { memberInvitation } from "@t3tools/client-runtime/member-enrollment";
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
  type MemberId,
  type MultiplayerAction,
  type MultiplayerPeople,
} from "@t3tools/contracts/multiplayer";
import { part, plural, useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Keyboard, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppBarProps } from "../../../components/ui/AppBar.types";
import { AppText as Text } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { tryCopyTextWithHaptic } from "../../../lib/copyTextWithHaptic";
import { useEnvironmentPresentation } from "../../../state/presentation";
import { multiplayerEnvironment } from "../../../state/threads";
import { OwnerJoinSection } from "../../multiplayer/BetaGate";
import { MemberAvatar } from "../../multiplayer/MemberAvatar";
import { memberIdentity } from "../../multiplayer/memberDevice";
import { sharedPairingUrl } from "../../multiplayer/pairingLinks";
import {
  sharedEnvironmentsAtom,
  useMultiplayer,
  useMultiplayerAction,
} from "../../multiplayer/useMultiplayer";
import { SettingsScreen } from "../components/SettingsScreen";
import { SettingsSection } from "../components/SettingsSection";
import { SettingsSelectRow } from "../components/SettingsSelectRow";
import { pushSettingsPage } from "../settings-navigation";
import { PairingQrCode, SendLinkRows } from "./PairingLinkDetails";
import { usePairingEndpoints } from "./useEnvironmentAccess";

const NAME_MAX_LENGTH = 40;

/** Who works in a commons: in the one the page was opened for, or in each that is connected. */
export function SettingsPeopleRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId?: EnvironmentId } | undefined>) {
  const gt = useGT();
  const commons = [...useAtomValue(sharedEnvironmentsAtom).keys()];
  const opened = route.params?.environmentId;
  const shown = opened === undefined ? commons : commons.filter((id) => id === opened);
  return (
    <PeoplePage title={gt`People`}>
      {shown.length === 0 ? (
        <Text className="px-2 text-base text-foreground-muted">
          {gt`Connect to a commons to see its people.`}
        </Text>
      ) : (
        <>
          {shown.map((environmentId) => (
            <CommonsPeople key={environmentId} environmentId={environmentId} />
          ))}
          <MyPublicKey />
        </>
      )}
    </PeoplePage>
  );
}

function CommonsPeople({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigation = useNavigation();
  const m = useMessages();
  const { people, label, connected } = useCommons(environmentId);
  const run = useMultiplayerAction(environmentId);
  if (people === null) return null;
  return (
    <>
      <SettingsSection
        title={label}
        footer={gt`Everyone here sees every thread. Each person signs in to their own coding agents. GitHub, Git and all other logins are shared.`}
      >
        {listedMembers(people).map((member) => (
          <MemberRow
            key={member.id}
            environmentId={environmentId}
            people={people}
            member={member}
          />
        ))}
        {people.canManage ? (
          <ListActionRow
            icon="plus"
            label={gt`Add person`}
            disabled={!connected}
            onPress={() => pushSettingsPage(navigation, "SettingsAddPerson", { environmentId })}
          />
        ) : null}
      </SettingsSection>
      {people.apps.map((app) => (
        <SettingsSection
          key={app.sessionId}
          title={app.name}
          footer={people.canManage ? commonsAppDescription(app, m) : undefined}
        >
          {people.canManage ? (
            <ListActionRow
              icon="xmark.circle"
              tone="danger"
              label={gt`Disconnect`}
              disabled={!connected}
              onPress={() =>
                void Dialog.confirm({
                  title: gt`Disconnect ${{ app: app.name }}?`,
                  message: m(disconnectAppWarning),
                  confirmText: gt`Disconnect`,
                  destructive: true,
                  onConfirm: () => void run({ type: "app.disconnect", sessionId: app.sessionId }),
                })
              }
            />
          ) : (
            <ListRowLayout label={app.name} description={commonsAppDescription(app, m)} />
          )}
        </SettingsSection>
      ))}
      {people.devices?.length ? (
        <SettingsSection title={gt`Your devices`}>
          {people.devices.map((device) =>
            device.current ? (
              <ListRowLayout
                key={device.sessionId}
                label={device.label}
                description={deviceActivity(device, m)}
              />
            ) : (
              <ListRow
                key={device.sessionId}
                label={device.label}
                description={deviceActivity(device, m)}
                detail={gt`Sign out`}
                disabled={!connected}
                onPress={() =>
                  void Dialog.confirm({
                    title: gt`Sign out ${{ device: device.label }}?`,
                    message: m(deviceSignOutWarning),
                    confirmText: gt`Sign out`,
                    destructive: true,
                    onConfirm: () =>
                      void run({ type: "device.revoke", sessionId: device.sessionId }),
                  })
                }
              />
            ),
          )}
        </SettingsSection>
      ) : null}
      {people.links.map((machine) =>
        machine.enrollDevices === undefined ? null : (
          <SettingsSection
            key={machine.sessionId}
            title={machine.label}
            footer={memberLinkDescription(machine, m)}
          >
            <ListActionRow
              icon="xmark.circle"
              tone="danger"
              label={gt`Unlink`}
              disabled={!connected}
              onPress={() =>
                void Dialog.confirm({
                  title: gt`Unlink ${{ source: machine.label }}?`,
                  message: m(unlinkWarning),
                  confirmText: gt`Unlink`,
                  destructive: true,
                  onConfirm: () => void run({ type: "link.revoke", sessionId: machine.sessionId }),
                })
              }
            />
          </SettingsSection>
        ),
      )}
      <OwnerJoinSection environmentId={environmentId} people={people} />
      <CommonsTexts environmentId={environmentId} people={people} />
    </>
  );
}

function MemberRow(props: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
  readonly member: Member;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const devices = useDevicesText();
  const { environmentId, people, member } = props;
  const { isMe, canLinkDevice } = memberActions(people, member);
  const row = {
    leading: <MemberAvatar name={member.name} />,
    label: member.name,
    description: devices(member),
    ...(isMe ? { detail: gt({ context: "marks yourself in a list of people" })`You` } : {}),
  };
  // A page about someone else has nothing for people who can't manage them.
  if (!canLinkDevice) return <ListRowLayout {...row} />;
  return (
    <ListRow
      {...row}
      onPress={() =>
        pushSettingsPage(navigation, "SettingsPerson", { environmentId, memberId: member.id })
      }
    />
  );
}

/** What the commons is for and what its agents are told. The owner's open a page to write each on. */
function CommonsTexts(props: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, people } = props;
  const { purpose, instructions } = people;
  if (people.canManage) {
    return (
      <SettingsSection>
        {purpose === undefined ? null : (
          <ListRow
            icon="info.circle"
            label={gt({ context: "noun, what a shared environment is for" })`Purpose`}
            description={purpose || gt`None`}
            oneLine
            onPress={() =>
              pushSettingsPage(navigation, "SettingsCommonsPurpose", { environmentId })
            }
          />
        )}
        <ListRow
          icon="text.alignleft"
          label={gt`Instructions for agents here`}
          description={instructions || gt`None`}
          oneLine
          onPress={() =>
            pushSettingsPage(navigation, "SettingsAgentInstructions", { environmentId })
          }
        />
      </SettingsSection>
    );
  }
  return (
    <>
      {purpose ? (
        <SettingsSection
          title={gt({ context: "noun, what a shared environment is for" })`Purpose`}
          footer={gt`What this commons is for. The owner writes it.`}
        >
          <Text selectable textRole="body" className="px-4 py-3 text-foreground">
            {purpose}
          </Text>
        </SettingsSection>
      ) : null}
      {instructions === "" ? null : (
        <SettingsSection
          title={gt`Instructions for agents here`}
          footer={gt`This text is injected into every agent session in this commons, just like an ${{ file: "AGENTS.md" }} file. The owner writes it.`}
        >
          <Text selectable textRole="body" className="px-4 py-3 text-foreground">
            {instructions}
          </Text>
        </SettingsSection>
      )}
    </>
  );
}

export function SettingsCommonsPurposeRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  const { people } = useCommons(environmentId);
  // A server that went back a release cannot keep a purpose.
  return people === null || !people.canManage || people.purpose === undefined ? (
    <UnavailablePage people={people} />
  ) : (
    <CommonsTextForm
      key={people.purpose}
      environmentId={environmentId}
      title={gt({ context: "noun, what a shared environment is for" })`Purpose`}
      footer={gt`What this commons is for, who it is for, and what does and does not belong here. Everyone here can read it, and their agents use it to choose where work belongs.`}
      placeholder={gt`For example: work on our web shop, for the whole team. No customer data.`}
      maxLength={ENVIRONMENT_PURPOSE_MAX_LENGTH}
      saved={people.purpose}
      action={(text) => ({ type: "purpose.set", text })}
    />
  );
}

export function SettingsAgentInstructionsRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  const { people } = useCommons(environmentId);
  return people === null || !people.canManage ? (
    <UnavailablePage people={people} />
  ) : (
    <CommonsTextForm
      key={people.instructions}
      environmentId={environmentId}
      title={gt`Instructions for agents here`}
      footer={gt`This text is injected into every agent session in this commons, just like an ${{ file: "AGENTS.md" }} file. It guides agents and does not restrict them.`}
      placeholder={gt`For example: ask before changing the database schema.`}
      maxLength={ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH}
      saved={people.instructions}
      action={(text) => ({ type: "instructions.set", text })}
    />
  );
}

/** Key it by `saved`: a text that someone else saved meanwhile replaces this one, as on the web. */
function CommonsTextForm(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly footer: string;
  readonly placeholder: string;
  readonly maxLength: number;
  readonly saved: string;
  readonly action: (text: string) => MultiplayerAction;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { label, connected } = useCommons(props.environmentId);
  const run = useMultiplayerAction(props.environmentId);
  const [text, setText] = useState(props.saved);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    Keyboard.dismiss();
    setSaving(true);
    const saved = await run(props.action(text));
    setSaving(false);
    if (saved && navigation.isFocused()) navigation.goBack();
  };
  return (
    <PeoplePage
      title={props.title}
      subtitle={label}
      disconnected={!connected}
      confirm={{
        label: gt({ context: "verb, save a form" })`Save`,
        disabled: !connected || text.trim() === props.saved,
        loading: saving,
        onPress: () => void save(),
      }}
    >
      <SettingsSection footer={props.footer}>
        <ListInputRow
          accessibilityLabel={props.title}
          placeholder={props.placeholder}
          multiline
          value={text}
          onChangeText={(next) => setText(next.slice(0, props.maxLength))}
          disabled={saving}
        />
      </SettingsSection>
    </PeoplePage>
  );
}

/** For a page that was opened before the commons or the permission for it went away. */
function UnavailablePage({ people }: { readonly people: MultiplayerPeople | null }) {
  const gt = useGT();
  return (
    <PeoplePage title={gt`People`}>
      <Text className="px-2 text-base text-foreground-muted">
        {people === null
          ? gt`Connect to a commons to see its people.`
          : gt`Only the owner can change this.`}
      </Text>
    </PeoplePage>
  );
}

function MyPublicKey() {
  const gt = useGT();
  return (
    <SettingsSection footer={gt`Identifies this device to an owner who invites people by key.`}>
      <ListActionRow
        icon="doc.on.doc"
        label={gt`Copy my public key`}
        onPress={() =>
          void memberIdentity()
            .then((key) => tryCopyTextWithHaptic(key.id, { target: "public key" }))
            .catch(() => Dialog.alert(gt`Could not load your public key.`))
        }
      />
    </SettingsSection>
  );
}

/** What this person may do with one person of a commons, themselves included. */
export function SettingsPersonRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly memberId: MemberId }>) {
  const { environmentId, memberId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const devices = useDevicesText();
  const { people, label, connected } = useCommons(environmentId);
  const run = useMultiplayerAction(environmentId);
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const [busy, setBusy] = useState<"link" | "name" | "key" | "remove" | null>(null);
  const member = people && listedMembers(people).find(({ id }) => id === memberId);
  if (!people || !member) {
    return (
      <PeoplePage title={gt`Person`}>
        <Text className="px-2 text-base text-foreground-muted">
          {people === null
            ? gt`Connect to a commons to see its people.`
            : gt`This person is no longer in the commons.`}
        </Text>
      </PeoplePage>
    );
  }
  const { canRename, canLinkDevice, canRemove, removableKeys } = memberActions(people, member);
  const during = async (what: NonNullable<typeof busy>, action: () => Promise<unknown>) => {
    setBusy(what);
    await action();
    setBusy(null);
  };
  const createLink = () =>
    during("link", async () => {
      const action = { type: "device.link", memberId } as const;
      const result = await run(action);
      if (result) setLink(newMemberLink(people, member.name, action, result));
    });
  const rename = (value: string) => {
    const name = value.trim().slice(0, NAME_MAX_LENGTH);
    if (name === "" || name === member.name) return;
    void during("name", () => run({ type: "name.set", name }));
  };
  const remove = () =>
    during("remove", async () => {
      if ((await run({ type: "member.remove", memberId })) && navigation.isFocused())
        navigation.goBack();
    });
  const disabled = !connected || busy !== null;
  const shownLink = link !== null && !isMemberLinkUsed(people, link) ? link : null;
  return (
    <PeoplePage title={member.name} subtitle={label} disconnected={!connected}>
      {shownLink === null ? null : (
        <MemberLink
          key={shownLink.token}
          environmentId={environmentId}
          link={shownLink}
          isMine={memberId === people.me}
        />
      )}
      <SettingsSection
        separated
        footer={
          member.devices === 0
            ? gt`A new link replaces the one they have not used.`
            : gt`A link signs in one more browser or phone as ${{ name: member.name }}.`
        }
      >
        <ListRowLayout
          leading={<MemberAvatar name={member.name} />}
          label={member.name}
          description={devices(member)}
        />
        {canRename ? (
          <ListActionRow
            icon="pencil"
            label={gt`Change name`}
            disabled={disabled}
            loading={busy === "name"}
            onPress={() =>
              void Dialog.prompt({
                title: gt`Your name`,
                message: gt`Others in the commons see it.`,
                initialValue: member.name,
                confirmText: gt({ context: "verb, save a form" })`Save`,
                onConfirm: rename,
              })
            }
          />
        ) : null}
        {canLinkDevice ? (
          <ListActionRow
            icon="link"
            label={member.devices === 0 ? gt`New link` : gt`Add a device`}
            disabled={disabled}
            loading={busy === "link"}
            onPress={() => void createLink()}
          />
        ) : null}
      </SettingsSection>
      {removableKeys.map((keyId) => (
        <SettingsSection key={keyId}>
          <Text selectable textRole="footnote" className="px-4 py-3 font-mono text-foreground">
            {keyId}
          </Text>
          <ListActionRow
            icon="xmark.circle"
            tone="danger"
            label={gt`Remove key`}
            disabled={disabled}
            onPress={() =>
              void Dialog.confirm({
                title: gt`Remove this key and sign out its devices?`,
                confirmText: gt`Remove key`,
                destructive: true,
                onConfirm: () =>
                  void during("key", () => run({ type: "member.key.remove", memberId, keyId })),
              })
            }
          />
        </SettingsSection>
      ))}
      {canRemove ? (
        <SettingsSection>
          <ListActionRow
            icon="xmark.circle"
            tone="danger"
            label={gt`Remove from the commons`}
            disabled={disabled}
            loading={busy === "remove"}
            onPress={() =>
              void Dialog.confirm({
                title: gt`Remove ${{ name: member.name }}?`,
                message: gt`Their devices are signed out, their agents stop, and their coding agent accounts are signed out here. Their messages stay, and so do other logins they added.`,
                confirmText: gt({ context: "verb, remove a person" })`Remove`,
                destructive: true,
                onConfirm: () => void remove(),
              })
            }
          />
        </SettingsSection>
      ) : null}
    </PeoplePage>
  );
}

export function SettingsAddPersonRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  const { people, label, connected } = useCommons(environmentId);
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  const canInviteByEmail = access?.canInvite === true;
  const run = useMultiplayerAction(environmentId);
  const [name, setName] = useState("");
  const [inviteMode, setInviteMode] = useState<"email" | "link" | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [email, setEmail] = useState("");
  const [keys, setKeys] = useState("");
  const [secret, setSecret] = useState(false);
  const [problem, setProblem] = useState(false);
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState<NewMemberLink | null>(null);
  const activeMode = inviteMode ?? (canInviteByEmail ? "email" : "link");
  const effectiveEmail = activeMode === "email" ? email : "";
  const needsLink = invitationNeedsLink(effectiveEmail, keys);
  if (people === null || !people.canManage) return <UnavailablePage people={people} />;
  if (link !== null) {
    return (
      <PeoplePage title={link.name} subtitle={label}>
        {isMemberLinkUsed(people, link) ? (
          <Text
            accessibilityLiveRegion="polite"
            className="px-2 text-base text-foreground-muted"
          >{gt`${{ name: link.name }} is in. The link no longer works.`}</Text>
        ) : (
          <MemberLink environmentId={environmentId} link={link} />
        )}
      </PeoplePage>
    );
  }
  const add = async () => {
    const trimmed = name.trim();
    const action =
      activeMode === "email" && !effectiveEmail.trim()
        ? null
        : memberInvitation(trimmed, effectiveEmail, keys, secret || needsLink);
    setProblem(action === null);
    if (action === null) return;
    Keyboard.dismiss();
    setAdding(true);
    const result = await run(action);
    setAdding(false);
    if (result) setLink(newMemberLink(people, trimmed, action, result));
  };
  return (
    <PeoplePage
      title={gt`Add person`}
      subtitle={label}
      disconnected={!connected}
      confirm={{
        label: gt`Add person`,
        disabled: !connected || name.trim() === "",
        loading: adding,
        onPress: () => void add(),
      }}
    >
      <SettingsSection
        footer={gt`A commons is a separate machine you share with people who were invited. Everyone in it can see and change everything there. Each person signs in to their own coding agents. All other logins saved there, such as GitHub, are for everyone.`}
      >
        <ListInputRow
          label={gt`Name`}
          value={name}
          onChangeText={(next) => setName(next.slice(0, NAME_MAX_LENGTH))}
          autoFocus
          disabled={adding}
          returnKeyType="done"
        />
        {access?.emailOriginMissing ? (
          <Text
            textRole="footnote"
            className="px-4 py-3"
          >{gt`Set T3CODE_EMAIL_ORIGINS on the server to enable email sign-in.`}</Text>
        ) : null}
        {canInviteByEmail ? (
          <SettingsSelectRow
            label={gt`Sign-in`}
            value={activeMode === "email" ? gt`Email` : gt`Invite link`}
            actions={[
              {
                id: "email",
                title: gt`Email`,
                state: activeMode === "email" ? ("on" as const) : ("off" as const),
              },
              {
                id: "link",
                title: gt`Invite link`,
                state: activeMode === "link" ? ("on" as const) : ("off" as const),
              },
            ]}
            onSelect={(id) => setInviteMode(id === "email" ? "email" : "link")}
          />
        ) : null}
        {activeMode === "email" ? (
          <ListInputRow
            label={gt`Email`}
            accessibilityLabel={gt`Required email`}
            placeholder={gt`name@example.com`}
            keyboard="verbatim"
            value={email}
            onChangeText={setEmail}
            disabled={adding}
            returnKeyType="done"
          />
        ) : null}
      </SettingsSection>
      <SettingsSection problem={problem ? gt`Check the email address and public keys.` : undefined}>
        <ListActionRow
          icon={showAdvanced ? "chevron.up" : "chevron.down"}
          label={showAdvanced ? gt`Less options` : gt`More options`}
          onPress={() => setShowAdvanced((open) => !open)}
        />
        {showAdvanced ? (
          <>
            <ListInputRow
              label={gt`Public keys`}
              accessibilityLabel={gt`Allowed public keys, separated by commas`}
              placeholder={gt`Optional`}
              keyboard="verbatim"
              value={keys}
              onChangeText={setKeys}
              disabled={adding}
              returnKeyType="done"
            />
            {!needsLink ? (
              <ListToggleRow
                label={gt`Also require a one-time invite link`}
                value={secret}
                disabled={adding}
                onValueChange={setSecret}
              />
            ) : null}
          </>
        ) : null}
      </SettingsSection>
    </PeoplePage>
  );
}

/** The link that lets a person or their next device in. Only the screen that made it has it. */
function MemberLink(props: {
  readonly environmentId: EnvironmentId;
  readonly link: NewMemberLink;
  readonly isMine?: boolean;
}) {
  const gt = useGT();
  const { link } = props;
  const endpoints = usePairingEndpoints(props.environmentId);
  const [endpointId, setEndpointId] = useState<string | null>(null);
  const endpoint = endpoints.find(({ id }) => id === endpointId) ?? endpoints[0];
  const title = gt`Link for ${{ name: link.name }}`;
  if (endpoint === undefined) {
    return (
      <SettingsSection title={title}>
        <Text textRole="body" className="px-4 py-3 text-foreground-muted">
          {gt`No address to share. Connect to the commons through an address that others can reach, then make a new link.`}
        </Text>
      </SettingsSection>
    );
  }
  const url = sharedPairingUrl(memberPairingUrl(endpoint.httpBaseUrl, link.token));
  return (
    <>
      <View className="items-center">
        <PairingQrCode url={url} />
      </View>
      <SettingsSection
        title={title}
        footer={
          isSignInLink(link.token)
            ? gt`Sign in with the invited email or public key.`
            : props.isMine
              ? gt`Works once, for one device.`
              : gt`It pairs one device, once. Send it to that person only.`
        }
      >
        <SendLinkRows url={url} />
        {endpoints.length > 1 ? (
          <SettingsSelectRow
            label={gt`Address`}
            value={endpoint.label}
            actions={endpoints.map((candidate) => ({
              id: candidate.id,
              title: candidate.label,
              subtitle: candidate.httpBaseUrl,
              state: candidate.id === endpoint.id ? ("on" as const) : ("off" as const),
            }))}
            onSelect={setEndpointId}
          />
        ) : null}
      </SettingsSection>
    </>
  );
}

function useCommons(environmentId: EnvironmentId) {
  const people = useMultiplayer(environmentId)?.people ?? null;
  const { presentation } = useEnvironmentPresentation(environmentId);
  return {
    people,
    label: presentation?.entry.target.label ?? "",
    connected: presentation?.connection.phase === "connected",
  };
}

function useDevicesText() {
  const gt = useGT();
  return (member: Member) =>
    member.devices === 0
      ? gt`Not connected yet`
      : gt`${plural(
          { count: member.devices },
          {
            one: part`${{ count: member.devices }} device`,
            other: part`${{ count: member.devices }} devices`,
          },
        )}`;
}

function PeoplePage(
  props: Pick<AppBarProps, "title" | "subtitle" | "confirm"> & {
    /** Says why the page's actions are off. */
    readonly disconnected?: boolean;
    readonly children: ReactNode;
  },
) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={props.title} subtitle={props.subtitle} confirm={props.confirm}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {props.disconnected ? (
          <Text className="px-2 text-sm text-foreground-muted">
            {gt`Connect this environment to manage it.`}
          </Text>
        ) : null}
        {props.children}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
