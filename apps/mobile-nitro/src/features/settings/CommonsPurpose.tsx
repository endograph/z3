import { EMAIL_NEEDS_ADDRESS } from "@t3tools/client-runtime/commons-share";
import { COMMONS_LINK_NOTE } from "@t3tools/client-runtime/member-join";
import {
  memberLinkDescription,
  deviceSignOutWarning,
  commonsAppDescription,
  deviceActivity,
  disconnectAppWarning,
  unlinkWarning,
} from "@t3tools/client-runtime/member-people";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ENVIRONMENT_PURPOSE_MAX_LENGTH } from "@t3tools/contracts/multiplayer";
import { msg } from "gt-i18n";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { useState } from "react";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { dismissKeyboard, showAlert } from "../../ui/uikit.ts";
import { OwnerJoinSection } from "../connection/BetaGate.tsx";
import { runMultiplayerAction } from "../multiplayer/useMultiplayerAction.ts";
import { FieldRow, Note, SettingsPage, TextBlock } from "./controls.tsx";

export function CommonsLinksSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const people = useCommonsPeople(environmentId);
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const access = useAtomValue(multiplayerEnvironment.accessAtom(environmentId));
  if (!people?.shared) return null;
  return (
    <>
      <GroupedSection>
        <GroupedRow
          icon="person.2"
          title={m(msg("People"))}
          chevron
          onPress={() => navigation.push("CommonsPeople", { environmentId })}
        />
      </GroupedSection>
      <Note>{m(COMMONS_LINK_NOTE)}</Note>
      {access?.emailOriginMissing ? <Note>{m(EMAIL_NEEDS_ADDRESS)}</Note> : null}
      {people.apps.map((app) => (
        <GroupedSection key={app.sessionId}>
          <GroupedRow
            title={app.name}
            subtitle={commonsAppDescription(app, m)}
            {...(people.canManage
              ? {
                  detail: m(msg("Disconnect")),
                  onPress: async () => {
                    const choice = await showAlert(
                      m(msg`Disconnect ${{ app: app.name }}?`),
                      m(disconnectAppWarning),
                      [
                        { title: m(msg("Cancel")), style: "cancel" },
                        { title: m(msg("Disconnect")), style: "destructive" },
                      ],
                    );
                    if (choice === 1)
                      await runMultiplayerAction(environmentId, {
                        type: "app.disconnect",
                        sessionId: app.sessionId,
                      });
                  },
                }
              : {})}
          />
        </GroupedSection>
      ))}
      {people.devices?.length ? (
        <GroupedSection title={m(msg("Your devices"))}>
          {people.devices.map((device) => (
            <GroupedRow
              key={device.sessionId}
              title={device.label}
              subtitle={deviceActivity(device, m)}
              {...(device.current
                ? {}
                : {
                    detail: m(msg("Sign out")),
                    onPress: async () => {
                      const choice = await showAlert(
                        m(msg`Sign out ${{ device: device.label }}?`),
                        m(deviceSignOutWarning),
                        [
                          { title: m(msg("Cancel")), style: "cancel" },
                          { title: m(msg("Sign out")), style: "destructive" },
                        ],
                      );
                      if (choice === 1)
                        await runMultiplayerAction(environmentId, {
                          type: "device.revoke",
                          sessionId: device.sessionId,
                        });
                    },
                  })}
            />
          ))}
        </GroupedSection>
      ) : null}
      {people.links.map((machine) =>
        machine.enrollDevices === undefined ? null : (
          <GroupedSection key={machine.sessionId}>
            <GroupedRow
              icon="link"
              title={machine.label}
              subtitle={memberLinkDescription(machine, m)}
              detail={m(msg("Unlink"))}
              onPress={async () => {
                const choice = await showAlert(
                  m(msg`Unlink ${{ source: machine.label }}?`),
                  m(unlinkWarning),
                  [
                    { title: m(msg("Cancel")), style: "cancel" },
                    { title: m(msg("Unlink")), style: "destructive" },
                  ],
                );
                if (choice === 1)
                  await runMultiplayerAction(environmentId, {
                    type: "link.revoke",
                    sessionId: machine.sessionId,
                  });
              }}
            />
          </GroupedSection>
        ),
      )}
      <OwnerJoinSection environmentId={environmentId} people={people} />
    </>
  );
}

const PURPOSE = msg({ context: "noun, what a shared environment is for" })`Purpose`;

/** Null anywhere but in a commons; its `purpose` is absent while offline and on older servers. */
const useCommonsPeople = (environmentId: EnvironmentId) =>
  useAtomValue(multiplayerEnvironment.stateAtom(environmentId))?.people ?? null;

/** What a commons is for. The owner's opens a page to write it on; members see no empty one. */
export function CommonsPurposeSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const people = useCommonsPeople(environmentId);
  if (people?.purpose === undefined) return null;
  if (people.canManage) {
    return (
      <GroupedSection>
        <GroupedRow
          icon="info.circle"
          title={m(PURPOSE)}
          subtitle={people.purpose || m(msg("None"))}
          chevron
          onPress={() => navigation.push("CommonsPurpose", { environmentId })}
        />
      </GroupedSection>
    );
  }
  if (people.purpose === "") return null;
  return (
    <GroupedSection
      title={m(PURPOSE)}
      footer={m(msg("What this commons is for. The owner writes it."))}
    >
      <TextBlock lines={[people.purpose]} />
    </GroupedSection>
  );
}

export function CommonsPurposeScreen() {
  const m = useMessages();
  const { environmentId } = useRoute().params as SettingsRoutes["CommonsPurpose"];
  const people = useCommonsPeople(environmentId);
  return people?.purpose === undefined || !people.canManage ? (
    <View layout={{ flex: 1 }}>
      <NavigationBar itemStyle="standard" title={{ text: m(PURPOSE) }} />
      <SettingsPage>
        <Note>{m(msg("Connect this environment to manage it."))}</Note>
      </SettingsPage>
    </View>
  ) : (
    // A text saved meanwhile on another device replaces this one, as in the other apps.
    <PurposeForm key={people.purpose} environmentId={environmentId} saved={people.purpose} />
  );
}

function PurposeForm(props: { readonly environmentId: EnvironmentId; readonly saved: string }) {
  const m = useMessages();
  const navigation = useNavigation();
  const label = useAtomValue(
    environmentPresentations.presentationAtom(props.environmentId),
    (presentation) => presentation?.entry.target.label,
  );
  const [text, setText] = useState(props.saved);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    dismissKeyboard();
    setSaving(true);
    const saved = await runMultiplayerAction(props.environmentId, { type: "purpose.set", text });
    setSaving(false);
    if (saved && navigation.isFocused()) navigation.goBack();
  };
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: m(PURPOSE), ...(label === undefined ? {} : { subtitle: label }) }}
        confirm={{
          label: m(msg({ context: "verb, save a form" })`Save`),
          disabled: text.trim() === props.saved || text.length > ENVIRONMENT_PURPOSE_MAX_LENGTH,
          busyLabel: saving ? m(msg("Saving…")) : undefined,
          onPress: () => void save(),
        }}
      />
      <SettingsPage lazy>
        <GroupedSection
          key="purpose"
          footer={m(
            msg(
              "What this commons is for, who it is for, and what does and does not belong here. Everyone here can read it, and their agents use it to choose where work belongs.",
            ),
          )}
          problem={
            text.length > ENVIRONMENT_PURPOSE_MAX_LENGTH
              ? m(msg`Use ${{ max: ENVIRONMENT_PURPOSE_MAX_LENGTH }} characters or fewer.`)
              : undefined
          }
        >
          <FieldRow
            multiline
            placeholder={m(
              msg("For example: work on our web shop, for the whole team. No customer data."),
            )}
            defaultValue={props.saved}
            disabled={saving}
            onChange={setText}
          />
        </GroupedSection>
      </SettingsPage>
    </View>
  );
}
