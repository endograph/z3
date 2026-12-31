/**
 * The private beta in the desktop app. Browsers have none, as the environment that serves the page
 * decides who may use it. Temporary: delete this file, its components in
 * `components/multiplayer/BetaGate.tsx` and follow the compile errors.
 */
import { makeBetaPass } from "@t3tools/client-runtime/beta-pass";
import { makeBetaSignIn } from "@t3tools/client-runtime/beta-sign-in";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { readPairingAppLink } from "@t3tools/shared/remote";
import * as Effect from "effect/Effect";

import { isElectron } from "../env";
import { signerLayer } from "./dpop";

const PASS_KEY = "pass";

/** IndexedDB, as for this app's device key. */
async function withStore<A>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<A>,
): Promise<A> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("z3.beta", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<A>((resolve, reject) => {
      const tx = db.transaction("keys", mode);
      const request = run(tx.objectStore("keys"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

let signer: Promise<ManagedRelay.ManagedRelayDpopSigner["Service"]> | undefined;

export const betaPass = makeBetaPass({
  issuer: isElectron ? (import.meta.env.T3CODE_BETA_PASS_ISSUER ?? "") : "",
  publicKeys: isElectron ? (import.meta.env.T3CODE_BETA_PASS_PUBLIC_KEYS ?? "") : "",
  storage: {
    read: () =>
      withStore("readonly", (store): IDBRequest<string | undefined> => store.get(PASS_KEY)),
    write: async (value) => {
      await withStore("readwrite", (store) => store.put(value, PASS_KEY));
    },
  },
  signer: () =>
    (signer ??= Effect.runPromise(
      Effect.service(ManagedRelay.ManagedRelayDpopSigner).pipe(Effect.provide(signerLayer)),
    ).catch((error: unknown) => {
      signer = undefined;
      throw error;
    })),
  random: () => crypto.getRandomValues(new Uint8Array(32)),
  device: "Z3-Desktop",
  open: async (url) => {
    const { readLocalApi } = await import("~/localApi");
    await readLocalApi()?.shell.openExternal(url);
  },
  fetch: (input, init) => globalThis.fetch(input, init),
});

export const betaSignIn = makeBetaSignIn(betaPass);

/** `betaSignIn.accept` for a link from the OS. `z3/desktop/boot.cjs` wraps those as pairing links. */
export const acceptBetaLink = (url: string) => betaSignIn.accept(readPairingAppLink(url) ?? url);

/** Before the app's first render. */
export function startBetaSignIn() {
  if (betaPass.status() !== "off") betaSignIn.start();
}

const heldLinks: Array<string> = [];

/** Links that opened the desktop app before someone signed in. They go on afterwards. */
export const takeHeldLinks = () => heldLinks.splice(0);

/** Listens for the finished sign-in while the app itself does not run, until the result is called. */
export function holdLinks() {
  const webLinks = window.desktopBridge?.webLinks;
  if (webLinks === undefined) return () => {};
  const stop = webLinks.onOpen((url) => {
    if (acceptBetaLink(url) === undefined) heldLinks.push(url);
  });
  void webLinks.setReady(true).catch(() => undefined);
  return () => {
    stop();
    void webLinks.setReady(false).catch(() => undefined);
  };
}
