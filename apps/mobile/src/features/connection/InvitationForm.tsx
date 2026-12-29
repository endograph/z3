import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { invitationUrl } from "../multiplayer/pairingLinks";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { PairingScanCard, useCameraAccess } from "./PairingScanCard";

/** For someone who opened the app before the invitation they were sent. */
export function InvitationForm(props: {
  readonly onInvitation: (url: string) => void;
  readonly onEnterDetails: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const camera = useCameraAccess();
  const [link, setLink] = useState("");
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
  const changeLink = (value: string) => {
    setLink(value);
    // A link typed by hand is not whole until it is submitted.
    const url = value.length - link.length > 1 ? invitationUrl(value.trim()) : null;
    if (url !== null) props.onInvitation(url);
  };
  const scan = async () => {
    setFailure(null);
    if (await camera.request()) setScanning(true);
  };

  return (
    <SettingsScreen title={gt`Invitation`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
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
          <View className="gap-3">
            <Button
              fullWidth
              tone="primary"
              label={gt`Paste invitation link`}
              onPress={() => void paste()}
            />
            {/* iOS lets someone refuse the button above access to what they copied. */}
            <AppTextInput
              accessibilityLabel={gt`Invitation link`}
              placeholder={gt`Or put the link here`}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              className="min-h-[52px] rounded-[26px] bg-grouped-card px-5 text-base text-foreground"
              value={link}
              onChangeText={changeLink}
              onSubmitEditing={() => open(link, gt`That is not an invitation link.`)}
            />
          </View>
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
