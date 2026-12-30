import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { connectPairingUrl, environmentAtAddressAtom } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { buildPairingUrl, parsePairingUrl } from "./pairing.ts";

/** Where the link of someone invited to one thread waits until they sign in with their email. */
export function ThreadInviteScreen({ pairingUrl }: { readonly pairingUrl: string }) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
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
    const result = await runAtomCommand(
      appAtomRegistry,
      connectPairingUrl,
      buildPairingUrl(host, code),
      { reportFailure: false },
    );
    // Someone who left meanwhile finds the thread in their list.
    if (!navigation.isFocused()) return;
    if (result._tag !== "Success") {
      setOpening(false);
      setFailure(
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Failed to pair with the environment.")),
      );
      return;
    }
    const { environmentId, threadId } = result.value;
    navigation.goBack();
    openAppLink(
      threadId === undefined ? { kind: "chats" } : { kind: "thread", environmentId, threadId },
    );
  };

  const address = host.replace(/^https?:\/\//, "");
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
            {m(msg("You are invited to a thread"))}
          </Text>
          <Text fontSize={14} color={theme.secondary} textAlign="center" numberOfLines={0}>
            {address}
          </Text>
        </View>
        <Text
          key="note"
          fontSize={16}
          lineHeight={22}
          color={theme.secondary}
          textAlign="center"
          numberOfLines={0}
        >
          {m(
            msg`Someone shared one thread on ${{ name: environment?.label ?? address }} with you. You can read it, not write in it. Sign in with the email address you were invited with.`,
          )}
        </Text>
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
          key="sign-in"
          fullWidth
          tone="primary"
          disabled={opening}
          label={opening ? m(msg("Opening the thread…")) : m(msg("Sign in with email"))}
          onPress={() => void signIn()}
        />
      </ScrollPage>
    </View>
  );
}
