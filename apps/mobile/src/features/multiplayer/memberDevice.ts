import { signInPrompt } from "@t3tools/client-runtime/email-rule";
import { MemberDevice, secureMemberIdentity } from "@t3tools/client-runtime/member-enrollment";
import { SIGN_IN_CALLBACK } from "@t3tools/shared/signInCallback";
import * as Layer from "effect/Layer";
import * as ExpoCrypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { getMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { betaPass } from "./betaPass";

export const memberIdentity = secureMemberIdentity({
  read: (key) => SecureStore.getItemAsync(key),
  write: (key, value) =>
    SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    }),
  random: () => ExpoCrypto.getRandomBytes(32),
});
export const deviceLayer = Layer.succeed(MemberDevice, {
  identity: memberIdentity,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Fixed client product name sent to the external attester.
  label: "Z3-Mobile",
  callback: SIGN_IN_CALLBACK,
  fetch: betaPass.fetch,
  ask: async (service) => {
    const { title, detail, confirm, cancel } = signInPrompt(service, await getMessages());
    return new Promise((resolve) => {
      void Dialog.confirm({
        title,
        message: detail,
        confirmText: confirm,
        cancelText: cancel,
        onConfirm: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  },
  attest: async (url) => {
    const { openAuthSessionAsync } = await import("expo-web-browser");
    const result = await openAuthSessionAsync(url, SIGN_IN_CALLBACK);
    if (result.type !== "success") throw new Error("Cancelled");
    return result.url;
  },
});
