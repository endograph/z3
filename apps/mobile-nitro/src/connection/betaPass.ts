/**
 * The private beta in this app. Temporary: delete this file, `features/connection/BetaGate.tsx`
 * and `bundler/betaPassValues.ts` and follow the compile errors.
 */
import { makeBetaPass } from "@t3tools/client-runtime/beta-pass";
import { makeBetaSignIn } from "@t3tools/client-runtime/beta-sign-in";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { SIGN_IN_SCHEME } from "@t3tools/shared/signInCallback";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Platform } from "nitro-ui-core";

import { makeLoadOrCreateProofKey } from "../cloud/dpop.ts";
import * as Crypto from "../platform/crypto.ts";
import { onAppStateChange } from "../platform/deviceSignals.ts";
import { t3Platform } from "../platform/native.ts";
import { startupFetch } from "./startupFetch.ts";

declare const __BETA_PASS_ISSUER__: string | undefined;
declare const __BETA_PASS_PUBLIC_KEYS__: string | undefined;

const PASS_KEY = "z3.beta.pass";

const signerLayer = DpopProof.layerSigner({
  keyStore: "expo-secure-store",
  loadOrCreateKey: Effect.suspend(() => makeLoadOrCreateProofKey(t3Platform())),
}).pipe(Layer.provide(Crypto.layer));
let signer: Promise<ManagedRelay.ManagedRelayDpopSigner["Service"]> | undefined;

export const betaPass = makeBetaPass({
  issuer: typeof __BETA_PASS_ISSUER__ === "undefined" ? "" : __BETA_PASS_ISSUER__,
  publicKeys: typeof __BETA_PASS_PUBLIC_KEYS__ === "undefined" ? "" : __BETA_PASS_PUBLIC_KEYS__,
  storage: {
    read: async () => t3Platform().getSecureItem(PASS_KEY),
    write: async (value) => t3Platform().setSecureItem(PASS_KEY, value),
  },
  signer: () =>
    (signer ??= Effect.runPromise(
      Effect.service(ManagedRelay.ManagedRelayDpopSigner).pipe(Effect.provide(signerLayer)),
    ).catch((error: unknown) => {
      signer = undefined;
      throw error;
    })),
  random: () => new Uint8Array(t3Platform().randomBytes(32)),
  device: "Z3-Mobile",
  open: async (url) => {
    const link = await t3Platform().openAuthURL(url, SIGN_IN_SCHEME);
    if (link !== undefined) await betaSignIn.accept(link);
  },
  fetch: startupFetch,
});

export const betaSignIn = makeBetaSignIn(betaPass, { browserReturns: Platform.OS === "ios" });

if (betaPass.status() !== "off") {
  betaSignIn.start();
  onAppStateChange((state) => {
    if (state === "active") void betaPass.refresh();
  });
}
