/** The private beta's sign-in screen. Temporary: see `connection/betaPass.ts`. */
import type { BetaPassStatus } from "@t3tools/client-runtime/beta-pass";
import { BETA_COPY, mayNeedOwnerJoin } from "@t3tools/client-runtime/beta-sign-in";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MultiplayerPeople } from "@t3tools/contracts/multiplayer";
import { parseUrl } from "@t3tools/shared/url";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, useRootContext, View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";

import { betaPass, betaSignIn } from "../../connection/betaPass.ts";
import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { useViewControllerSize } from "../../navigation/createSheetStackNavigator.tsx";
import { installAppLinks } from "../../navigation/rootNavigation.ts";
import { connectExpectedPairingUrl } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { SecureTextField } from "../../ui/SecureTextField.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert } from "../../ui/uikit.ts";
import { runMultiplayerAction } from "../multiplayer/useMultiplayerAction.ts";
import { WelcomeIntro } from "./WelcomeIntro.tsx";
import { buttonLayout, palettes } from "./WelcomeScreen.tsx";

export const useBetaSignIn = () => useSyncExternalStore(betaSignIn.subscribe, betaSignIn.view);

/** Stands in front of the whole app until someone signed in. */
export function BetaGate({ children }: { readonly children: ReactNode }) {
  const { screen } = useBetaSignIn();
  if (screen === "open") return children;
  // The launch screen's color shows for the moment it takes to read this device's sign-in.
  return screen === "wait" ? null : <SignInScreen />;
}

function SignInScreen() {
  const m = useMessages();
  const theme = useTheme();
  const colors = palettes[theme.appearance];
  const { width, height } = useViewControllerSize(useRootContext());
  const insets = useSafeArea("top", "left", "right");
  const bottomInset = useBottomInset();
  const { step, failure } = useBetaSignIn();
  const [enteringCode, setEnteringCode] = useState(false);
  const [code, setCode] = useState("");
  const busy = step === "busy" || step === "finishing";
  const availableHeight = Math.max(0, height - insets.top - bottomInset);
  const artWidth = Math.min(600, Math.max(0, width - insets.left - insets.right));

  // The finished sign-in comes back as a link.
  useEffect(installAppLinks, []);

  const submitCode = (value: string) => {
    if (!busy && value.trim() !== "") void betaSignIn.enterCode(value);
  };
  const label =
    step === "finishing"
      ? BETA_COPY.finishing
      : enteringCode
        ? BETA_COPY.submitCode
        : step === "browser"
          ? BETA_COPY.signInAgain
          : BETA_COPY.signIn;
  const note = failure ?? (step === "browser" && !enteringCode ? BETA_COPY.waiting : null);
  return (
    <ScrollView
      style={{ background: colors.background }}
      contentInsetAdjustmentBehavior="never"
      showsVerticalScrollIndicator={false}
    >
      <ScrollViewContent
        layout={{
          alignItems: "center",
          justifyContent: "center",
          minHeight: height,
          paddingTop: insets.top,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingBottom: bottomInset + 24,
        }}
      >
        <WelcomeIntro
          scheme={theme.appearance}
          width={Math.min(artWidth, (Math.max(140, availableHeight - 322) * 640) / 380)}
        >
          <Text
            fontSize={32}
            lineHeight={39}
            fontWeight="bold"
            color={colors.foreground}
            numberOfLines={0}
            textAlign="center"
          >
            {m(BETA_COPY.title)}
          </Text>
          <Text
            fontSize={17}
            lineHeight={24}
            color={colors.muted}
            numberOfLines={0}
            textAlign="center"
            layout={{ marginTop: 12, maxWidth: 310 }}
          >
            {m(BETA_COPY.intro)}
          </Text>
          {enteringCode ? (
            <View
              layout={{
                alignSelf: "stretch",
                marginTop: 28,
                paddingHorizontal: 16,
                borderWidth: 1,
              }}
              style={{ borderColor: theme.inputBorder, cornerRadius: 18 }}
            >
              <SecureTextField
                placeholder={m(BETA_COPY.code)}
                editable={!busy}
                onChangeText={setCode}
                onSubmit={submitCode}
              />
            </View>
          ) : null}
          <Pressable
            disabled={busy}
            onPress={() => (enteringCode ? submitCode(code) : void betaSignIn.signIn())}
            layout={{ marginTop: enteringCode ? 12 : 28, ...buttonLayout }}
            style={{ background: colors.foreground, cornerRadius: 18, opacity: busy ? 0.6 : 1 }}
          >
            <Text
              fontSize={17}
              fontWeight="bold"
              color={colors.background}
              numberOfLines={0}
              textAlign="center"
              layout={{ flexShrink: 1 }}
            >
              {m(label)}
            </Text>
          </Pressable>
          {note === null ? null : (
            <Text
              fontSize={15}
              lineHeight={21}
              color={failure === null ? colors.muted : theme.danger}
              numberOfLines={0}
              textAlign="center"
              layout={{ marginTop: 16 }}
            >
              {m(note)}
            </Text>
          )}
          <Pressable
            disabled={busy}
            onPress={() => setEnteringCode(!enteringCode)}
            layout={{
              marginTop: 12,
              minHeight: 44,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text fontSize={15} color={colors.muted} numberOfLines={0} textAlign="center">
              {m(enteringCode ? BETA_COPY.back : BETA_COPY.openCode)}
            </Text>
          </Pressable>
        </WelcomeIntro>
      </ScrollViewContent>
    </ScrollView>
  );
}

/** For Settings: nothing unless someone signed in. */
export function betaAccountRows(status: BetaPassStatus, m: MessageResolver) {
  if (status !== "signed-in" && status !== "reviewer") return [];
  return [
    {
      id: "betaAccount",
      icon: "checkmark.shield",
      title: m(BETA_COPY.account),
      detail: m(status === "reviewer" ? BETA_COPY.reviewer : BETA_COPY.signedIn),
      open: () => {
        void confirmAlert({
          title: m(BETA_COPY.signOutTitle),
          message: m(BETA_COPY.signOutDetail),
          confirmTitle: m(BETA_COPY.signOut),
          destructive: true,
        }).then((confirmed) => (confirmed ? betaPass.signOut() : undefined));
      },
    },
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
  const m = useMessages();
  const { status } = useBetaSignIn();
  const connection = Option.getOrUndefined(
    useAtomValue(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
  const [busy, setBusy] = useState(false);
  if (connection === undefined || !mayNeedOwnerJoin(status, people)) return null;
  const join = async () => {
    // The link would pair this device at an address of T3 Connect, which does not last.
    if (
      connection.target._tag !== "BearerConnectionTarget" ||
      !/^https?:$/u.test(parseUrl(connection.httpBaseUrl)?.protocol ?? "")
    ) {
      alert(
        m(msg("This needs a direct connection")),
        m(
          msg("Connect to the commons at its own address, not through T3 Connect. Then try again."),
        ),
      );
      return;
    }
    const link = await runMultiplayerAction(environmentId, {
      type: "device.link",
      memberId: people.me,
    });
    if (link?.token === undefined) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      connectExpectedPairingUrl,
      {
        pairingUrl: memberPairingUrl(connection.httpBaseUrl, link.token),
        expectedEnvironmentId: environmentId,
      },
      { reportFailure: false, reportDefect: false },
    );
    if (result._tag === "Success") alert(m(msg("This device joined as you")), "");
    else if (!isAtomCommandInterrupted(result))
      alert(
        m(msg("That did not work")),
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
      );
  };
  return (
    <GroupedSection title={m(BETA_COPY.ownerTitle)} footer={m(BETA_COPY.ownerDetail)}>
      <GroupedRow
        icon="arrow.clockwise"
        title={m(BETA_COPY.ownerJoin)}
        disabled={busy}
        onPress={() => {
          setBusy(true);
          void join()
            .catch(() => alert(m(msg("That did not work")), m(msg("Try again."))))
            .finally(() => setBusy(false));
        }}
      />
    </GroupedSection>
  );
}
