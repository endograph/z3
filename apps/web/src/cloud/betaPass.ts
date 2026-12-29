/**
 * The private beta on desktop and in the page of a commons. Temporary: delete this file, its
 * components in `components/multiplayer/BetaGate.tsx` and follow the compile errors.
 */
import { makeBetaPass } from "@t3tools/client-runtime/beta-pass";
import { makeBetaSignIn } from "@t3tools/client-runtime/beta-sign-in";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import type { AuthSessionState } from "@t3tools/contracts/auth";
import { readPairingAppLink } from "@t3tools/shared/remote";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { isElectron } from "../env";
import { signerLayer } from "./dpop";

const RETURN_KEY = "z3.beta.return";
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
  issuer: import.meta.env.T3CODE_BETA_PASS_ISSUER ?? "",
  publicKeys: import.meta.env.T3CODE_BETA_PASS_PUBLIC_KEYS ?? "",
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
  device: isElectron ? "Z3-Desktop" : "Z3-Web",
  open: async (url) => {
    if (isElectron) {
      const { readLocalApi } = await import("~/localApi");
      await readLocalApi()?.shell.openExternal(url);
      return;
    }
    sessionStorage.setItem(RETURN_KEY, pageHref);
    window.location.assign(url);
  },
  fetch: (input, init) => globalThis.fetch(input, init),
  ...(isElectron || typeof location === "undefined" ? {} : { page: location.origin }),
});

export const betaSignIn = makeBetaSignIn(betaPass);

/** `betaSignIn.accept` for a link from the OS. `z3/desktop/boot.cjs` wraps those as pairing links. */
export const acceptBetaLink = (url: string) => betaSignIn.accept(readPairingAppLink(url) ?? url);

/** The address this page was opened with. The router takes tokens out of it before it asks. */
let pageHref = "";
let landed: Promise<void> | undefined;

export const betaSignInLanded = () => landed;
export const betaPageHref = () => pageHref;

/** Takes in a sign-in that came back to this page, and goes back to where it started. */
export function landBetaSignIn() {
  const { href, origin } = window.location;
  landed = betaSignIn.accept(href);
  if (landed !== undefined) {
    const from = sessionStorage.getItem(RETURN_KEY);
    window.history.replaceState(null, "", from?.startsWith(`${origin}/`) ? from : "/");
  }
  sessionStorage.removeItem(RETURN_KEY);
  pageHref = window.location.href;
  betaSignIn.start();
}

class BetaSignInRequired extends Schema.TaggedError<BetaSignInRequired>()(
  "BetaSignInRequired",
  {},
) {}
export const isBetaSignInRequired = Schema.is(BetaSignInRequired);

/** The session state says when this page belongs to a commons that wants a pass. */
export async function requireBetaSignIn(session: AuthSessionState) {
  if (session.betaPassRequired !== true) return;
  await betaPass.refresh();
  // Without a session there is nothing to admit yet: pairing shows the pass itself.
  if (betaPass.status() === "signed-in" && !session.authenticated) return;
  throw new BetaSignInRequired();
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
