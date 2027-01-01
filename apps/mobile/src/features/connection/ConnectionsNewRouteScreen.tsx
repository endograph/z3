import { peerNoticeMessage } from "@t3tools/client-runtime/member-people";
import { environmentCatalog } from "../../connection/catalog";
import { useAtomCommand } from "../../state/use-atom-command";
import { memberIdentity } from "../multiplayer/memberDevice";
import * as Clipboard from "expo-clipboard";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { COMMONS_JOIN_NOTE } from "@t3tools/client-runtime/member-join";
import { isMemberPairingUrl, isThreadInviteUrl } from "@t3tools/client-runtime/member-link";
import { useMessages, T, useGT } from "gt-react-native";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAuth } from "@clerk/expo";
import * as Haptics from "expo-haptics";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { AppText as Text, AppTextInput, type AppTextInputProps } from "../../components/ui/AppText";
import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { CloudEnvironmentRows } from "./CloudEnvironmentRows";
import {
  autoConnectReport,
  devAutoConnectAttemptAtom,
  pairingLinksAllowed,
} from "./devAutoConnect";
import { invitationUrl, serverPairingUrl } from "../multiplayer/pairingLinks";
import { InvitationForm } from "./InvitationForm";
import { PairingScanCard, useCameraAccess } from "./PairingScanCard";
import { JoinCommonsScreen } from "./JoinCommonsScreen";
import { ThreadInviteScreen } from "./ThreadInviteScreen";
import { linkedEnvironmentPrefillAtom } from "./linkedEnvironmentPrefill";
import { splitEnvironmentSections } from "./environmentSections";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { openAccount } from "../layout/account-presentation";

type ConnectionsNewRouteParams = {
  readonly mode?: string;
  readonly pairingUrl?: string;
  readonly autoConnect?: string;
  readonly routeFor?: EnvironmentId;
  /** A linked machine this app chose to pair with; its details come from app state, never the link. */
  readonly linked?: string;
};

export function ConnectionsNewRouteScreen({
  route,
}: StaticScreenProps<ConnectionsNewRouteParams | undefined>) {
  const params = route.params ?? {};
  // Store builds ignore the prefill so a link can never supply an attacker-chosen host and token.
  // Z3 lets an invitation through, on a screen that shows the address and asks first.
  const givenPairingUrl = params.pairingUrl?.trim() ?? "";
  const invitedUrl = invitationUrl(givenPairingUrl);
  const routePairingUrl = invitedUrl ?? (pairingLinksAllowed() ? givenPairingUrl : "");
  const known = useAtomValue(linkedEnvironmentPrefillAtom);
  const linked = known !== null && known.environmentId === params.linked ? known : null;
  // A new prefill link replaces whatever the form held.
  return (
    <Pairing
      key={`${routePairingUrl}:${linked?.environmentId ?? ""}`}
      cloud={hasCloudPublicConfig() && params.mode !== "direct"}
      isInvitation={invitedUrl !== null}
      expectsInvitation={params.mode === "invitation"}
      routePairingUrl={routePairingUrl}
      routeFor={params.routeFor ?? linked?.environmentId}
      linked={linked}
    />
  );
}

/** The form, or for an invitation a plain question with the form behind it. */
function Pairing({
  cloud,
  isInvitation,
  expectsInvitation,
  ...props
}: Omit<PairingFormProps, "onInvitation"> & {
  readonly cloud: boolean;
  readonly isInvitation: boolean;
  /** They said they have an invitation, but its link has not been opened. */
  readonly expectsInvitation: boolean;
}) {
  const [entering, setEntering] = useState(expectsInvitation);
  const [joining, setJoining] = useState(isInvitation);
  const [pairingUrl, setPairingUrl] = useState(props.routePairingUrl);
  if (joining) {
    return isThreadInviteUrl(pairingUrl) ? (
      <ThreadInviteScreen pairingUrl={pairingUrl} />
    ) : (
      <JoinCommonsScreen
        pairingUrl={pairingUrl}
        onEnterDetails={() => {
          setEntering(false);
          setJoining(false);
        }}
        onUseAnother={() => {
          setPairingUrl("");
          setEntering(true);
          setJoining(false);
        }}
      />
    );
  }
  const openInvitation = (url: string) => {
    setPairingUrl(url);
    setJoining(true);
  };
  if (entering) {
    return (
      <InvitationForm onInvitation={openInvitation} onEnterDetails={() => setEntering(false)} />
    );
  }
  const Form = cloud ? CloudPairingForm : PairingForm;
  return <Form {...props} routePairingUrl={pairingUrl} onInvitation={openInvitation} />;
}

type PairingFormProps = {
  readonly routePairingUrl: string;
  readonly routeFor: EnvironmentId | undefined;
  readonly linked: { readonly label: string; readonly host: string | null } | null;
  readonly onInvitation: (pairingUrl: string) => void;
};

function CloudPairingForm(props: PairingFormProps) {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  return (
    <PairingForm
      {...props}
      account={isSignedIn ? "signed-in" : isLoaded ? "signed-out" : "loading"}
    />
  );
}

function PairingForm({
  routePairingUrl,
  routeFor,
  linked,
  onInvitation,
  account,
}: PairingFormProps & { readonly account?: "loading" | "signed-in" | "signed-out" }) {
  const m = useMessages();
  const offers = useAtomValue(environmentCatalog.peerNotices);
  const respond = useAtomCommand(environmentCatalog.respondToPeer);
  const gt = useGT();
  const { connectionPairingUrl, onChangeConnectionPairingUrl, onConnectPress } =
    useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [initialPairing] = useState(() => parsePairingUrl(routePairingUrl || connectionPairingUrl));
  const [hostInput, setHostInput] = useState(linked?.host ?? initialPairing.host);
  const [codeInput, setCodeInput] = useState(initialPairing.code);
  const [forShared, setForShared] = useState(() => isMemberPairingUrl(routePairingUrl));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // The user's own edit or submit dismisses the dev auto-connect report.
  const [ownAttempt, setOwnAttempt] = useState(false);
  const autoConnect = autoConnectReport(
    useAtomValue(devAutoConnectAttemptAtom),
    routePairingUrl,
    ownAttempt,
  );
  const connecting = isSubmitting || autoConnect.connecting;
  const pairingConnectionError = submitError ?? autoConnect.error;
  const camera = useCameraAccess();
  const screenFocused = useIsFocused();
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records unmount so a pairing that settles after this form is gone does not update or navigate
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [scannerLocked, setScannerLocked] = useState(false);
  const addsRoute = routeFor !== undefined && linked === null;
  const showSignIn = !addsRoute && (account === "signed-out" || account === "loading");
  const signInFirst = showSignIn && !routeFor && !routePairingUrl;
  // Wait for a tap when sign-in comes first, and park the camera after a good scan.
  const [scannerPaused, setScannerPaused] = useState(signInFirst);
  const cameraActive = camera.granted && screenFocused && !scannerPaused;

  const headerIconColor = useUniwindTheme()["--color-icon"];

  const connectDisabled = connecting || hostInput.trim().length === 0;

  const clearError = () => {
    setSubmitError(null);
    setOwnAttempt(true);
  };

  // A route to a saved environment is not something to join.
  const openInvitation = (value: string) => {
    const url = routeFor === undefined ? invitationUrl(value) : null;
    if (url === null) return false;
    onInvitation(url);
    return true;
  };

  // A pasted pairing link fills both fields, whichever one it lands in.
  const fillFromPairingLink = (value: string): boolean => {
    const pairingUrl = serverPairingUrl(value);
    if (openInvitation(pairingUrl)) return true;
    const pairing = parsePairingUrl(pairingUrl);
    if (!pairing.code) return false;
    setForShared(isMemberPairingUrl(value));
    setHostInput(pairing.host);
    setCodeInput(pairing.code);
    return true;
  };

  const handleHostChange = (value: string) => {
    if (!fillFromPairingLink(value)) setHostInput(value);
    clearError();
  };

  const handleCodeChange = (value: string) => {
    if (!fillFromPairingLink(value)) setCodeInput(value);
    clearError();
  };

  const handleScanPress = async () => {
    if (await camera.request()) setScannerPaused(false);
  };

  const handleQrScan = ({ data }: { readonly data: string }) => {
    if (scannerLocked) {
      return;
    }

    setScannerLocked(true);

    try {
      const pairingUrl = serverPairingUrl(extractPairingUrlFromQrPayload(data));
      if (openInvitation(pairingUrl)) return;
      const { host, code } = parsePairingUrl(pairingUrl);
      setHostInput(host);
      setCodeInput(code);
      setForShared(isMemberPairingUrl(pairingUrl));
      onChangeConnectionPairingUrl(pairingUrl);
      setScannerPaused(true);
      setScannerLocked(false);
    } catch (error) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Dialog.alert(
        gt`Invalid QR code`,
        error instanceof Error
          ? (errorDisplayMessage(error, m) ?? error.message)
          : gt`Scanned QR code was not recognized.`,
      );
      setTimeout(() => {
        setScannerLocked(false);
      }, 600);
    }
  };

  const handleSubmit = async () => {
    const pairingUrl = buildPairingUrl(hostInput, codeInput);
    setOwnAttempt(true);
    setSubmitError(null);
    setIsSubmitting(true);
    onChangeConnectionPairingUrl(pairingUrl);
    const outcome = await onConnectPress(pairingUrl, routeFor);
    if (!mountedRef.current) return;
    setIsSubmitting(false);
    setSubmitError(outcome.error);
    if (!navigation.isFocused()) return;
    if (outcome.ok || !outcome.wentBack)
      void Haptics.notificationAsync(
        outcome.ok
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Error,
      );
    if (outcome.ok) {
      // Replacing with Home would nest it inside any sheet below; return to the opener.
      if (!navigation.canGoBack()) {
        navigation.dispatch(StackActions.replace("Home"));
      } else {
        // Added from the Settings list, the new environment shows on Environments.
        leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
      }
    }
  };

  const signIn = showSignIn ? (
    <View className="gap-2">
      <Button
        fullWidth
        tone="primary"
        label={gt`Sign in to ${{ product: "T3 Connect" }}`}
        disabled={account === "loading"}
        onPress={openAccount}
      />
      <Text className="px-2 text-center text-sm leading-normal text-foreground-muted">
        {gt`Connect to all your computers automatically.`}
      </Text>
    </View>
  ) : null;

  return (
    <SettingsScreen
      title={
        linked
          ? gt`Connect to ${{ environment: linked.label }}`
          : addsRoute
            ? gt`Add route`
            : gt`Add environment`
      }
      actions={[
        {
          accessibilityLabel: connecting
            ? gt({ context: "connection status" })`Connecting`
            : addsRoute
              ? gt`Add route`
              : gt`Add environment`,
          loading: connecting,
          icon: "checkmark",
          tintColor: headerIconColor,
          disabled: connectDisabled,
          onPress: () => {
            void handleSubmit();
          },
        },
      ]}
    >
      <ScrollView
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: signInFirst ? 16 : 4,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <View collapsable={false} className="gap-6.5">
          {signInFirst ? signIn : null}
          {routeFor === undefined &&
            offers
              .filter((row) => row.status !== "added")
              .map((row) => (
                <Button
                  key={row.via + row.environmentId}
                  label={
                    peerNoticeMessage(row, m) + (row.status === "failed" ? " · " + gt`Retry` : "")
                  }
                  disabled={row.status === "requested"}
                  onPress={() => void respond(row)}
                />
              ))}
          <PairingScanCard
            compact={signInFirst}
            cameraActive={cameraActive}
            onScan={handleQrScan}
            onScanPress={() => void handleScanPress()}
          />

          <View collapsable={false} className="gap-2">
            <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
              {gt`Or enter the address and code`}
            </Text>
            <View
              collapsable={false}
              className={cn(
                "overflow-hidden rounded-[26px] border-continuous border bg-grouped-card",
                pairingConnectionError ? "border-danger-foreground" : "border-transparent",
              )}
            >
              <PairingInputRow
                label={gt`Address`}
                keyboardType="url"
                placeholder="192.168.1.100:3773"
                value={hostInput}
                onChangeText={handleHostChange}
              />
              <View className="ml-4 border-t border-border-subtle" />
              <PairingInputRow
                label={gt({ context: "pairing code field" })`Code`}
                placeholder={gt`Pairing code`}
                returnKeyType="go"
                value={codeInput}
                onChangeText={handleCodeChange}
                onSubmitEditing={() => {
                  if (!connectDisabled) void handleSubmit();
                }}
              />
            </View>
            <Text
              accessibilityLiveRegion="polite"
              className={cn(
                "px-4 text-sm leading-normal",
                pairingConnectionError ? "text-danger-foreground" : "text-foreground-muted",
              )}
            >
              {pairingConnectionError ??
                (linked
                  ? gt`Create a pairing code on ${{ environment: linked.label }}, in its Settings → Sharing & access or with \`t3 auth pairing create\`, and enter it here.`
                  : forShared
                    ? m(COMMONS_JOIN_NOTE)
                    : gt`For machines on your local network or tailnet. The machine keeps its own provider credentials.`)}
            </Text>
          </View>

          <Button
            label={gt`Copy my public key`}
            tone="secondary"
            onPress={() =>
              void memberIdentity()
                .then((key) => Clipboard.setStringAsync(key.id))
                .catch(() => setSubmitError(gt`Could not load your public key.`))
            }
          />
          {account === "signed-in" && !addsRoute ? <T3ConnectSection /> : null}
          {!signInFirst ? signIn : null}
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

function T3ConnectSection() {
  const { connectedEnvironments, onSetEnvironmentEnabled, onRemoveEnvironmentPress } =
    useRemoteConnections();
  const { connectedCloudEnvironments } = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });

  return (
    <View collapsable={false} className="gap-2">
      <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
        <T>Or use the managed relay</T>
      </Text>
      <CloudEnvironmentRows
        connectedCloudEnvironments={connectedCloudEnvironments}
        onSetEnvironmentEnabled={onSetEnvironmentEnabled}
        onRemoveEnvironment={onRemoveEnvironmentPress}
        showHeader={false}
      />
    </View>
  );
}

function PairingInputRow({
  label,
  ...inputProps
}: Omit<AppTextInputProps, "accessibilityLabel" | "className"> & {
  readonly label: string;
}) {
  return (
    <View collapsable={false} className="min-h-[48px] flex-row items-center gap-3 px-4">
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="w-20 text-base leading-[23px] text-foreground-muted"
      >
        {label}
      </Text>
      <AppTextInput
        {...inputProps}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        lineBreakModeIOS="middle"
        textAlignVertical="center"
        className="min-h-[48px] flex-1 self-stretch rounded-none border-0 bg-transparent p-0 text-base leading-[23px]"
      />
    </View>
  );
}
