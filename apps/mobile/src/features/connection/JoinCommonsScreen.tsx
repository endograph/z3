import { unsupportedEnrollment } from "@t3tools/client-runtime/member-people";
import { linkNoticeAtom } from "../../state/linkNotice";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { applyFilter, defaultFilter } from "@t3tools/client-runtime/state/thread-workspaces";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  COMMONS_NOTE,
  COMMONS_TRUST,
  isPersonalInvitation,
  joinFailure,
  PERSONAL_TOOLS_NOTE,
} from "@t3tools/client-runtime/member-join";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { COMMONS_LINK_PATH, COMMONS_SIGN_IN_CODE } from "@t3tools/shared/remote";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentCatalog } from "../../connection/catalog";
import { resetRootStack } from "../../lib/root-stack-reset";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentAtAddressAtom } from "../../state/environmentAtAddress";
import { useLinkPersonalHubOnJoin, useEnrollmentSources } from "../../state/memberLinks";
import {
  environmentConnectedAtom,
  pairEnvironment,
} from "../../state/use-remote-environment-registry";
import { useThreadWorkspaces } from "../home/home-list-options";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { memberIdentity } from "../multiplayer/memberDevice";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { buildPairingUrl, parsePairingUrl } from "./pairing";

const NOT_CONNECTED = Atom.make(false);

/** Shows the threads of one environment, whatever was open before. */
function useOpenEnvironmentThreads() {
  const navigation = useNavigation();
  const tabs = useWorkspaceTabControls();
  const { list, update } = useThreadWorkspaces();
  return (environmentId: EnvironmentId) => {
    if (appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.size > 1) {
      void update(applyFilter(list, { ...defaultFilter, environments: [environmentId] }));
    }
    tabs?.dispatch({ type: "select", tab: "threads" });
    resetRootStack(navigation, (state) => ({
      ...state,
      index: 0,
      routes: [state.routes.find((route) => route.name === "Home") ?? { name: "Home" }],
    }));
  };
}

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
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const openThreads = useOpenEnvironmentThreads();
  const sources = useEnrollmentSources();
  const [chosen, setChosen] = useState<string | null>(null);
  const ownLinkSource = sources.find((source) => source.environmentId === chosen);
  const linkPersonalHub = useLinkPersonalHubOnJoin();
  const { host, code } = parsePairingUrl(pairingUrl);
  const effectiveCode = code || COMMONS_SIGN_IN_CODE;
  const commons = AsyncResult.getOrElse(useAtomValue(environmentAtAddressAtom(host)), () => null);
  const isIn = useAtomValue(
    commons === null ? NOT_CONNECTED : environmentConnectedAtom(commons.environmentId),
  );
  const [joining, setJoining] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const join = async () => {
    setJoining(true);
    setFailure(null);
    const outcome = await pairEnvironment(
      code ? buildPairingUrl(host, code) : `${host}${COMMONS_LINK_PATH}`,
    );
    if (outcome.ok || !outcome.wentBack)
      void Haptics.notificationAsync(
        outcome.ok
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Error,
      );
    if (outcome.ok) {
      if (ownLinkSource) {
        const attempt = async (replace = false) => {
          const linked = await linkPersonalHub(outcome.environmentId, ownLinkSource, replace);
          if (linked?.kind === "unsupported") {
            appAtomRegistry.set(linkNoticeAtom, { message: m(unsupportedEnrollment) });
            return;
          }
          if (linked?.kind === "linked") return;
          const kept = linked?.kind === "kept";
          appAtomRegistry.set(linkNoticeAtom, {
            message: kept
              ? gt`Update the existing link to add your other devices?`
              : gt`Joined, but could not link ${{ source: ownLinkSource.label }}`,
            action: {
              label: kept ? gt`Replace link` : gt`Retry`,
              onPress: () => void attempt(kept),
            },
          });
        };
        void attempt();
      }
      if (navigation.isFocused()) openThreads(outcome.environmentId);
      return;
    }
    if (!navigation.isFocused()) return;
    const plain = joinFailure(outcome.cause);
    setJoining(false);
    setFailure(plain === null ? outcome.error : m(plain));
  };
  const copyKey = () =>
    void memberIdentity()
      .then((key) => Clipboard.setStringAsync(key.id))
      .then(() => setCopied(true))
      .catch(() => setFailure(gt`Could not load your public key.`));

  // There each device signs in for itself, and by email only.
  const ownSignIn = commons?.ownSignIn === true;
  const showOpen = isIn && !joining && commons !== null;
  return (
    <SettingsScreen title={gt`Join a commons`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <View className="gap-6">
          <View className="gap-1.5">
            <Text accessibilityRole="header" className="text-center text-3xl font-t3-bold">
              {commons === null
                ? gt`Join the commons`
                : showOpen
                  ? gt`You are in ${{ name: commons.label }}`
                  : gt`Join ${{ name: commons.label }}`}
            </Text>
            <Text selectable className="text-center text-sm text-foreground-muted">
              {host.replace(/^https:\/\//, "")}
            </Text>
          </View>
          {failure === null ? null : <Notice tone="danger" message={failure} />}
          {showOpen ? (
            <Button
              fullWidth
              tone="primary"
              label={gt({ context: "verb, goes to a commons" })`Open`}
              onPress={() => openThreads(commons.environmentId)}
            />
          ) : (
            <Button
              fullWidth
              tone="primary"
              label={
                joining
                  ? gt({ context: "progress, entering a commons" })`Joining…`
                  : gt({ context: "verb, enters a commons" })`Join`
              }
              loading={joining}
              onPress={() => void join()}
            />
          )}
          {!showOpen && !ownSignIn && sources.length > 0 ? (
            <View className="gap-3">
              {sources.map((source) => (
                <View key={source.environmentId} className="flex-row items-center gap-3">
                  <Text className="flex-1 text-sm">{gt`Add my other devices through ${{ source: source.label }}`}</Text>
                  <ThemedSwitch
                    accessibilityLabel={gt`Add my other devices through ${{ source: source.label }}`}
                    disabled={joining}
                    value={chosen === source.environmentId}
                    onValueChange={(next) => setChosen(next ? source.environmentId : null)}
                  />
                </View>
              ))}
              <Text className="text-sm text-foreground-muted">{gt`Devices that can manage this computer can join as you. Agents need approval.`}</Text>
              <Text className="text-sm text-foreground-muted">{m(PERSONAL_TOOLS_NOTE)}</Text>
            </View>
          ) : null}
          <Text className="text-center text-sm leading-normal text-foreground-muted">
            {m(COMMONS_NOTE)}
          </Text>
          <Text className="text-center text-sm leading-normal">{m(COMMONS_TRUST)}</Text>
          <View>
            {isPersonalInvitation(effectiveCode) && !ownSignIn ? (
              <Button
                tone="text"
                fullWidth
                size="compact"
                label={copied ? gt`Copied` : gt`Copy my public key`}
                disabled={joining}
                onPress={copyKey}
              />
            ) : null}
            <Button
              fullWidth
              tone="text"
              size="compact"
              label={gt`Enter the details yourself`}
              disabled={joining}
              onPress={onEnterDetails}
            />
          </View>
        </View>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
