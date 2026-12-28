import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentAtAddressAtom } from "../../state/environmentAtAddress";
import { pairEnvironment } from "../../state/use-remote-environment-registry";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { buildPairingUrl, parsePairingUrl } from "./pairing";

/** Where the link of someone invited to one thread waits until they sign in with their email. */
export function ThreadInviteScreen({ pairingUrl }: { readonly pairingUrl: string }) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const selectDetail = useSelectWorkspaceDetail();
  const tabs = useWorkspaceTabControls();
  const { host, code } = parsePairingUrl(pairingUrl);
  const environment = AsyncResult.getOrElse(
    useAtomValue(environmentAtAddressAtom(host)),
    () => null,
  );
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const signIn = async () => {
    setOpening(true);
    setFailure(null);
    const outcome = await pairEnvironment(buildPairingUrl(host, code));
    // Someone who left meanwhile finds the thread in their list.
    if (!navigation.isFocused()) return;
    void Haptics.notificationAsync(
      outcome.ok
        ? Haptics.NotificationFeedbackType.Success
        : Haptics.NotificationFeedbackType.Error,
    );
    if (!outcome.ok) {
      setOpening(false);
      setFailure(outcome.error);
      return;
    }
    tabs?.dispatch({ type: "select", tab: "threads" });
    if (outcome.threadId === undefined) {
      navigation.navigate("Home");
      return;
    }
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(outcome.environmentId),
        threadId: String(outcome.threadId),
      },
    });
  };

  const name = environment?.label ?? host.replace(/^https?:\/\//, "");
  return (
    <SettingsScreen title={gt`Invitation`}>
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
              {gt`You are invited to a thread`}
            </Text>
            <Text selectable className="text-center text-sm text-foreground-muted">
              {host.replace(/^https?:\/\//, "")}
            </Text>
          </View>
          <Text className="text-center leading-normal text-foreground-secondary">
            {gt`Someone shared one thread on ${{ name }} with you. You can read it, not write in it. Sign in with the email address you were invited with.`}
          </Text>
          {failure === null ? null : <Notice tone="danger" message={failure} />}
          <Button
            fullWidth
            tone="primary"
            label={opening ? gt`Opening the thread…` : gt`Sign in with email`}
            loading={opening}
            onPress={() => void signIn()}
          />
        </View>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
