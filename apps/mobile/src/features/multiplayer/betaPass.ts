/**
 * The private beta in this app. Temporary: delete this file and `BetaGate.tsx` and follow the
 * compile errors.
 */
import { makeBetaPass } from "@t3tools/client-runtime/beta-pass";
import { makeBetaSignIn } from "@t3tools/client-runtime/beta-sign-in";
import { BETA_PASS_NATIVE_CALLBACK } from "@t3tools/shared/betaPass";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import Constants from "expo-constants";
import * as ExpoCrypto from "expo-crypto";
import * as Linking from "expo-linking";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";

import { liveFetch } from "../../lib/liveFetch";
import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { signerLayer } from "../cloud/dpop";

const PASS_KEY = "z3.beta.pass";

let signer: Promise<ManagedRelay.ManagedRelayDpopSigner["Service"]> | undefined;

const extra = Constants.expoConfig?.extra;
export const betaPass = makeBetaPass({
  issuer: extra?.betaPass?.issuer ?? "",
  publicKeys: extra?.betaPass?.publicKeys ?? "",
  storage: {
    read: async () => {
      await whenProtectedDataAvailable();
      return SecureStore.getItemAsync(PASS_KEY);
    },
    write: (value) =>
      SecureStore.setItemAsync(PASS_KEY, value, {
        // A renewal may finish after the phone locked.
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      }),
  },
  signer: () =>
    (signer ??= Effect.runPromise(
      Effect.service(ManagedRelay.ManagedRelayDpopSigner).pipe(Effect.provide(signerLayer)),
    ).catch((error: unknown) => {
      signer = undefined;
      throw error;
    })),
  random: () => ExpoCrypto.getRandomBytes(32),
  device: "Z3-Mobile",
  open: async (url) => {
    const { openAuthSessionAsync } = await import("expo-web-browser");
    const result = await openAuthSessionAsync(url, BETA_PASS_NATIVE_CALLBACK);
    if (result.type === "success") await betaSignIn.accept(result.url);
  },
  fetch: liveFetch,
});

export const betaSignIn = makeBetaSignIn(betaPass, { browserReturns: true });

let heldLink: string | null = null;
let launchLinkRead = false;

export const hasHeldLink = () => heldLink !== null;

/** The link the app opens with: one that came while the sign-in was in front, or the launch's own. */
export async function takeLaunchLink(readInitial: () => Promise<string | null>) {
  // iOS keeps the link of a launch, which must not open again after someone signed out and in.
  const initial = launchLinkRead ? null : await readInitial();
  launchLinkRead = true;
  const link = heldLink ?? initial;
  heldLink = null;
  return link === null || betaSignIn.accept(link) !== undefined ? null : link;
}

export function installBetaPass(): () => void {
  if (betaPass.status() === "off") return () => {};
  const stop = betaSignIn.start();
  const links = Linking.addEventListener("url", ({ url }) => {
    if (betaSignIn.accept(url) === undefined && betaSignIn.view().screen !== "open") heldLink = url;
  });
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active") void betaPass.refresh();
  });
  // Android can end the app behind its browser, which then opens it again with the sign-in.
  void Linking.getInitialURL().then((url) => {
    if (url === null || betaSignIn.accept(url) === undefined || Platform.OS !== "android") return;
    // The link carries the pass and its renewal, so the activity must not keep it.
    Linking.clearInitialURL();
    void consumeAndroidLaunchIntent("url").catch(() => {});
  });
  return () => {
    stop();
    links.remove();
    foreground.remove();
  };
}
