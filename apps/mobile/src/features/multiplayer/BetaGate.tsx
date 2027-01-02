/** The private beta's sign-in screen. Temporary: see `betaPass.ts`. */
import {
  BETA_COPY,
  mayNeedOwnerJoin,
  ownerJoinAddress,
} from "@t3tools/client-runtime/beta-sign-in";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react-native";
import * as SplashScreen from "expo-splash-screen";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StatusBar, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { preloadWelcomeArt, WelcomeIntro, welcomePalettes } from "../../components/ui/WelcomeIntro";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { connectPairingUrl } from "../../connection/onboarding";
import { markLaunchSplashHidden } from "../../lib/launch-splash";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { betaPass, betaSignIn } from "./betaPass";
import { useMultiplayerAction } from "./useMultiplayer";

export const useBetaSignIn = () => useSyncExternalStore(betaSignIn.subscribe, betaSignIn.view);

/** Stands in front of the whole app until someone signed in. The splash covers the wait before. */
export function BetaGate({ children }: { readonly children: ReactNode }) {
  const { screen } = useBetaSignIn();
  if (screen === "open") return children;
  if (screen === "wait") return null;
  return (
    <SafeAreaProvider>
      <SignInScreen />
    </SafeAreaProvider>
  );
}

function SignInScreen() {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { colorScheme } = useControlTheme();
  const colors = welcomePalettes[colorScheme];
  const { step, failure } = useBetaSignIn();
  const [enteringCode, setEnteringCode] = useState(false);
  const [code, setCode] = useState("");
  const [drawn, setDrawn] = useState(false);
  const busy = step !== "start";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native splash stays until the artwork that continues it is decoded
  useEffect(() => {
    void preloadWelcomeArt(colorScheme)
      .catch(() => {})
      .then(() => setDrawn(true));
  }, [colorScheme]);

  const submitCode = () => {
    if (!busy && code.trim() !== "") void betaSignIn.enterCode(code);
  };

  if (!drawn) return null;
  return (
    <View
      className="flex-1"
      style={{ backgroundColor: colors.background }}
      onLayout={() => {
        void SplashScreen.hide();
        markLaunchSplashHidden();
      }}
    >
      <StatusBar barStyle={colors.statusBar} />
      <ScreenScrollView
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="never"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          alignItems: "center",
          paddingTop: insets.top,
          paddingBottom: Math.max(insets.bottom, 20) + 24,
        }}
      >
        <WelcomeIntro>
          <Text
            accessibilityRole="header"
            className="text-center font-t3-bold"
            style={{ fontSize: 32, lineHeight: 39, letterSpacing: -1.25, color: colors.foreground }}
          >
            {m(BETA_COPY.title)}
          </Text>
          <Text
            className="mt-3 max-w-[310px] text-center"
            style={{ fontSize: 17, lineHeight: 24, color: colors.muted }}
          >
            {m(BETA_COPY.intro)}
          </Text>
          {enteringCode ? (
            <View className="mt-7 w-full">
              <SecretTextInput
                accessibilityLabel={m(BETA_COPY.code)}
                placeholder={m(BETA_COPY.code)}
                value={code}
                onChangeText={setCode}
                editable={!busy}
                onSubmitEditing={submitCode}
              />
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => (enteringCode ? submitCode() : void betaSignIn.signIn())}
            className="mt-7 min-h-[54px] w-full items-center justify-center rounded-[18px] px-4 py-3 active:opacity-75 disabled:opacity-60"
            style={{ backgroundColor: colors.foreground }}
          >
            <Text
              className="text-center font-t3-bold"
              style={{ fontSize: 17, color: colors.background }}
            >
              {m(
                step === "finishing"
                  ? BETA_COPY.finishing
                  : enteringCode
                    ? BETA_COPY.submitCode
                    : BETA_COPY.signIn,
              )}
            </Text>
          </Pressable>
          {failure === null ? null : (
            <Text
              accessibilityLiveRegion="polite"
              className="mt-4 text-center text-danger-foreground"
              style={{ fontSize: 15, lineHeight: 21 }}
            >
              {m(failure)}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => setEnteringCode(!enteringCode)}
            className="mt-3 min-h-11 items-center justify-center px-4 active:opacity-70"
          >
            <Text style={{ fontSize: 15, color: colors.muted }}>
              {m(enteringCode ? BETA_COPY.back : BETA_COPY.openCode)}
            </Text>
          </Pressable>
        </WelcomeIntro>
      </ScreenScrollView>
    </View>
  );
}

/** For Settings: nothing unless someone signed in. */
export function useBetaAccountRow() {
  const gt = useGT();
  const m = useMessages();
  const { status } = useBetaSignIn();
  if (status !== "signed-in" && status !== "reviewer") return [];
  return [
    {
      id: "betaAccount",
      icon: "checkmark.shield",
      label: m(BETA_COPY.account),
      value: m(status === "reviewer" ? BETA_COPY.reviewer : BETA_COPY.signedIn),
      onPress: () =>
        void Dialog.confirm({
          title: m(BETA_COPY.signOutTitle),
          message: m(BETA_COPY.signOutDetail),
          confirmText: m(BETA_COPY.signOut),
          destructive: true,
          onConfirm: () =>
            void betaPass
              .signOut()
              .catch(() => Dialog.alert(gt`That did not work`, gt`Try again.`)),
        }),
    } as const,
  ];
}

/** Lets an owner whose device was paired with a plain code join again as themselves. */
export function OwnerJoinSection({
  environmentId,
  people,
}: {
  readonly environmentId: EnvironmentId;
  readonly people: MultiplayerPeople;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status } = useBetaSignIn();
  const run = useMultiplayerAction(environmentId);
  const connect = useAtomCommand(connectPairingUrl, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const connection = Option.getOrUndefined(usePreparedConnection(environmentId));
  if (connection === undefined || !mayNeedOwnerJoin(status, people, connection)) return null;
  const join = async () => {
    // The link would pair this device at an address of T3 Connect, which does not last.
    const address = ownerJoinAddress(connection);
    if (address === null) {
      Dialog.alert(
        gt`This needs a direct connection`,
        gt`Connect to the commons at its own address, not through T3 Connect. Then try again.`,
      );
      return;
    }
    const link = await run({ type: "device.link", memberId: people.me });
    if (link?.token === undefined) return;
    const result = await connect({
      pairingUrl: memberPairingUrl(address, link.token),
      expectedEnvironmentId: environmentId,
    });
    if (result._tag === "Success") Dialog.alert(gt`This device joined as you`);
    else if (!isAtomCommandInterrupted(result))
      Dialog.alert(
        gt`That did not work`,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      );
  };
  return (
    <SettingsSection title={m(BETA_COPY.ownerTitle)} footer={m(BETA_COPY.ownerDetail)}>
      <ListActionRow
        icon="arrow.clockwise"
        label={m(BETA_COPY.ownerJoin)}
        loading={busy}
        onPress={() => {
          setBusy(true);
          void join()
            .catch(() => Dialog.alert(gt`That did not work`, gt`Try again.`))
            .finally(() => setBusy(false));
        }}
      />
    </SettingsSection>
  );
}
