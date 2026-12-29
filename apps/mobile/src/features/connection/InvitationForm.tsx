import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { invitationUrl } from "../multiplayer/pairingLinks";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { PairingScanCard, useCameraAccess } from "./ConnectionsNewRouteScreen";

/** For someone who opened the app before the invitation they were sent. */
export function InvitationForm(props: {
  readonly onInvitation: (url: string) => void;
  readonly onEnterDetails: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const camera = useCameraAccess();
  const [scanning, setScanning] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const open = (text: string, failed: string) => {
    const url = invitationUrl(text.trim());
    if (url !== null) {
      props.onInvitation(url);
      return;
    }
    setScanning(false);
    setFailure(failed);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  };
  const paste = async () => {
    const text = await Clipboard.getStringAsync().catch(() => "");
    open(
      text,
      gt`No invitation link was copied. Copy the whole link you were sent, then try again.`,
    );
  };
  const scan = async () => {
    setFailure(null);
    if (await camera.request()) setScanning(true);
  };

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
              {gt`Open your invitation`}
            </Text>
            <Text className="text-center text-base leading-normal text-foreground-muted">
              {gt`Tap the link you were sent, or copy it and paste it here.`}
            </Text>
          </View>
          {failure === null ? null : <Notice tone="danger" message={failure} />}
          <Button
            fullWidth
            tone="primary"
            label={gt`Paste invitation link`}
            onPress={() => void paste()}
          />
          <PairingScanCard
            compact
            hint={gt`If the invitation is open on another screen.`}
            cameraActive={camera.granted && scanning && focused}
            onScan={({ data }) => open(data, gt`That code is not an invitation.`)}
            onScanPress={() => void scan()}
          />
          <Button
            fullWidth
            tone="text"
            size="compact"
            label={gt`Enter the details yourself`}
            onPress={props.onEnterDetails}
          />
        </View>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
