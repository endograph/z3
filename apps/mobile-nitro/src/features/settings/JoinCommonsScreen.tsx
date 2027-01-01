import { unsupportedEnrollment } from "@t3tools/client-runtime/member-people";
import { ToggleRow } from "./controls.tsx";
import { useAtomValue } from "@effect/atom-react";
import {
  COMMONS_JOIN_NOTE,
  PERSONAL_TOOLS_NOTE,
  isPersonalInvitation,
  joinFailure,
} from "@t3tools/client-runtime/member-join";
import {
  createMemberLinkSourceAtoms,
  linkAsMember,
  linkPersonalHubOnJoin,
  reachableMachine,
} from "@t3tools/client-runtime/state/member-links";
import { COMMONS_LINK_PATH, COMMONS_SIGN_IN_CODE } from "@t3tools/shared/remote";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { alert, showToast } from "../../ui/uikit.ts";
import { memberIdentity } from "../../connection/memberDevice.ts";
import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { copyText } from "../../platform/native.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { relayEnvironmentDiscovery } from "../../state/cloud.ts";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import {
  connectPairingUrl,
  environmentAtAddressAtom,
  environmentPresentations,
} from "../../state/environments.ts";
import { multiplayerEnvironment } from "../../state/multiplayer.ts";
import { peerLinkEnvironment } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { buildPairingUrl, parsePairingUrl } from "./pairing.ts";

const { enrollmentSourcesAtom } = createMemberLinkSourceAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
  canLinkAtom: peerLinkEnvironment.link.permissionAtom,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
});

const QUIET = { reportFailure: false, reportDefect: false } as const;

/**
 * Where a link into a commons waits in the app. The link works once, so it is only sent when
 * "Join" is pressed; until then the commons is just asked for its name.
 */
export function JoinCommonsScreen({
  pairingUrl,
  onEnterDetails,
}: {
  readonly pairingUrl: string;
  readonly onEnterDetails: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { host, code } = parsePairingUrl(pairingUrl);
  const effectiveCode = code || COMMONS_SIGN_IN_CODE;
  const sources = useAtomValue(enrollmentSourcesAtom);
  const [chosen, setChosen] = useState<string | null>(null);
  const ownLinkSource = sources.find((source) => source.environmentId === chosen);
  const commons = AsyncResult.getOrElse(useAtomValue(environmentAtAddressAtom(host)), () => null);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const isIn =
    commons !== null && presentations.get(commons.environmentId)?.connection.phase === "connected";
  const [joining, setJoining] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const openChats = () => {
    navigation.goBack();
    openAppLink({ kind: "chats" });
  };
  const join = async () => {
    setJoining(true);
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      connectPairingUrl,
      code ? buildPairingUrl(host, code) : `${host}${COMMONS_LINK_PATH}`,
    );
    if (result._tag === "Success") {
      if (ownLinkSource) {
        const runLink = (replaceExisting: boolean) => {
          const readMachine = (id: typeof result.value.environmentId) =>
            reachableMachine(
              id,
              appAtomRegistry.get(environmentPresentations.presentationAtom(id)),
              appAtomRegistry.get(relayEnvironmentDiscovery.stateValueAtom).environments,
            );
          return linkPersonalHubOnJoin({
            heldLinks: peerLinkEnvironment.list({
              environmentId: ownLinkSource.environmentId,
              input: {},
            }),
            replaceExisting,
            registry: appAtomRegistry,
            sharedId: result.value.environmentId,
            source: ownLinkSource,
            peopleAtom: multiplayerEnvironment.peopleAtom,
            presentationAtom: environmentPresentations.presentationAtom,
            readMachine,
            link: (choice, sharedId) =>
              linkAsMember(choice, {
                machine: readMachine(sharedId),
                run: (target) =>
                  runAtomCommand(appAtomRegistry, multiplayerEnvironment.run, target, QUIET),
                link: (target) =>
                  runAtomCommand(appAtomRegistry, peerLinkEnvironment.link, target, QUIET),
                m,
              }),
          });
        };
        const attempt = async (replace = false) => {
          const linked = await runLink(replace);
          if (linked?.kind === "unsupported") {
            alert(m(msg("Join a commons")), m(unsupportedEnrollment));
            return;
          }
          if (linked?.kind === "linked") return;
          const kept = linked?.kind === "kept";
          showToast({
            message: kept
              ? m(msg`Update the existing link to add your other devices?`)
              : m(msg`Joined, but could not link ${{ source: ownLinkSource.label }}`),
            actionTitle: kept ? m(msg`Replace link`) : m(msg`Retry`),
            onAction: () => void attempt(kept),
            onDismiss: () => {},
          });
        };
        void attempt();
      }
      if (navigation.isFocused()) openChats();
      return;
    }
    if (!navigation.isFocused()) return;
    const error = Cause.squash(result.cause);
    setJoining(false);
    setFailure(m(joinFailure(error) ?? (error instanceof Error ? error.message : String(error))));
  };

  const showOpen = isIn && !joining;
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar itemStyle="standard" />
      <ScrollPage
        gap={24}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
        background={theme.screen}
      >
        <View key="intro" layout={{ alignItems: "center", gap: 6 }}>
          <Text
            fontSize={30}
            fontWeight="bold"
            color={theme.foreground}
            textAlign="center"
            numberOfLines={0}
          >
            {commons === null
              ? m(msg("Join the commons"))
              : showOpen
                ? m(msg`You are in ${{ name: commons.label }}`)
                : m(msg`Join ${{ name: commons.label }}`)}
          </Text>
          <Text fontSize={14} color={theme.secondary} textAlign="center" numberOfLines={0}>
            {host.replace(/^https:\/\//, "")}
          </Text>
        </View>
        {failure === null ? null : (
          <Text
            key="failure"
            fontSize={16}
            lineHeight={22}
            color={theme.danger}
            textAlign="center"
            numberOfLines={0}
          >
            {failure}
          </Text>
        )}
        <Button
          key="join"
          fullWidth
          tone="primary"
          disabled={joining}
          label={
            showOpen
              ? m(msg({ context: "verb, goes to a commons" })`Open`)
              : joining
                ? m(msg({ context: "progress, entering a commons" })`Joining…`)
                : m(msg({ context: "verb, enters a commons" })`Join`)
          }
          onPress={showOpen ? openChats : () => void join()}
        />
        {!showOpen && sources.length > 0 ? (
          <View key="choices" layout={{ gap: 8 }}>
            {sources.map((source) => (
              <ToggleRow
                key={source.environmentId}
                title={m(msg`Add my other devices through ${{ source: source.label }}`)}
                value={source.environmentId === chosen}
                onChange={(next) => setChosen(next ? source.environmentId : null)}
                disabled={joining}
              />
            ))}
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {m(msg`Devices that can manage this computer can join as you. Agents need approval.`)}
            </Text>
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {m(PERSONAL_TOOLS_NOTE)}
            </Text>
          </View>
        ) : null}
        <Text
          key="note"
          fontSize={14}
          lineHeight={20}
          color={theme.secondary}
          textAlign="center"
          numberOfLines={0}
        >
          {m(COMMONS_JOIN_NOTE)}
        </Text>
        <View key="more" layout={{ alignItems: "center" }}>
          {isPersonalInvitation(effectiveCode) ? (
            <Button
              compact
              tone="text"
              disabled={joining}
              label={m(msg("Copy my public key"))}
              onPress={() =>
                void memberIdentity()
                  .then((key) => copyText(key.id))
                  .catch(() => setFailure(m(msg("Could not load your public key."))))
              }
            />
          ) : null}
          <Button
            compact
            tone="text"
            disabled={joining}
            label={m(msg("Enter the details yourself"))}
            onPress={onEnterDetails}
          />
        </View>
      </ScrollPage>
    </View>
  );
}
