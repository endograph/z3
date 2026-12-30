import { MemberDevice, secureMemberIdentity } from "@t3tools/client-runtime/member-enrollment";
import * as Layer from "effect/Layer";
import * as ExpoCrypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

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
  callback: "z3://attest",
  fetch: betaPass.fetch,
  attest: async (url) => {
    const { openAuthSessionAsync } = await import("expo-web-browser");
    const result = await openAuthSessionAsync(url, "z3://attest");
    if (result.type !== "success") throw new Error("Cancelled");
    return result.url;
  },
});
