import {
  commonsAppDescription,
  disconnectAppWarning,
  memberLinkDescription,
  deviceSignOutWarning,
  deviceActivity,
  listedMembers,
  unlinkWarning,
} from "@t3tools/client-runtime/member-people";
import { SIGNED_OUT_DEVICE } from "@t3tools/client-runtime/own-sign-in";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ENVIRONMENT_INSTRUCTIONS_MAX_LENGTH,
  ENVIRONMENT_PURPOSE_MAX_LENGTH,
  type MemberId,
  type MultiplayerAction,
  type MultiplayerPeople,
} from "@t3tools/contracts/multiplayer";
import * as Atom from "effect/reactivity/Atom";
import { type ReactNode, useState } from "react";
import { Keyboard } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppBarProps } from "../../../components/ui/AppBar.types";
import { AppText as Text } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { tryCopyTextWithHaptic } from "../../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../../state/server";
import { OwnerJoinSection } from "../../multiplayer/BetaGate";
import { MemberRow, PersonDetails, useCommons } from "../../multiplayer/CommonsPeople";
import { EmailRuleSection } from "../../multiplayer/EmailRule";
import { memberIdentity } from "../../multiplayer/memberDevice";
import {
  sharedEnvironmentsAtom,
  useMultiplayerAction,
  useOwnSignIn,
} from "../../multiplayer/useMultiplayer";
import { SettingsScreen } from "../components/SettingsScreen";
import { SettingsSection } from "../components/SettingsSection";
import { pushSettingsPage } from "../settings-navigation";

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
          <MyPublicKey commons={shown} />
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
  const ownSignIn = useOwnSignIn(environmentId);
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
            people={people}
            member={member}
            onOpen={() =>
              pushSettingsPage(navigation, "SettingsPerson", { environmentId, memberId: member.id })
            }
          />
        ))}
        <ListActionRow
          icon="person.badge.plus"
          label={gt({ context: "verb, lets people into a commons" })`Share`}
          disabled={!connected}
          onPress={() => navigation.navigate("ShareCommons", { environmentId })}
        />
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
                    message: m(ownSignIn ? SIGNED_OUT_DEVICE : deviceSignOutWarning),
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
            footer={memberLinkDescription(machine, m, ownSignIn)}
          >
            <ListActionRow
              icon="xmark.circle"
              tone="danger"
              label={gt`Unlink`}
              disabled={!connected}
              onPress={() =>
                void Dialog.confirm({
                  title: gt`Unlink ${{ source: machine.label }}?`,
                  ...(ownSignIn ? {} : { message: m(unlinkWarning) }),
                  confirmText: gt`Unlink`,
                  destructive: true,
                  onConfirm: () => void run({ type: "link.revoke", sessionId: machine.sessionId }),
                })
              }
            />
          </SettingsSection>
        ),
      )}
      <EmailRuleSection environmentId={environmentId} people={people} connected={connected} />
      <OwnerJoinSection environmentId={environmentId} people={people} />
      <CommonsTexts environmentId={environmentId} people={people} />
    </>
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

const takesKeysAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    key
      .split("\n")
      .some(
        (id) => !get(serverEnvironment.configValueAtom(id as EnvironmentId))?.environment.ownSignIn,
      ),
  ),
);

/** Left out where each commons in view signs people in at a service of its own. */
function MyPublicKey({ commons }: { readonly commons: ReadonlyArray<EnvironmentId> }) {
  const gt = useGT();
  if (!useAtomValue(takesKeysAtom(commons.join("\n")))) return null;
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

export function SettingsPersonRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly memberId: MemberId }>) {
  const { environmentId, memberId } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const { people, label, connected } = useCommons(environmentId);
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
  return (
    <PeoplePage title={member.name} subtitle={label} disconnected={!connected}>
      <PersonDetails
        environmentId={environmentId}
        people={people}
        member={member}
        connected={connected}
        onRemoved={() => {
          if (navigation.isFocused()) navigation.goBack();
        }}
      />
    </PeoplePage>
  );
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
