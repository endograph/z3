import {
  enrollMember,
  MemberDevice,
  openMemberCallback,
  readSignInReturn,
  type MemberIdentity,
  SignInAttempt,
} from "@t3tools/client-runtime/member-enrollment";
import { memberPairingUrl } from "@t3tools/client-runtime/member-link";
import { signInPrompt, signInWaiting } from "@t3tools/client-runtime/own-sign-in";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import type { MemberAlgorithm, MemberEnrollResponse } from "@t3tools/contracts/multiplayer";
import { memberAlgorithms, memberKeyId, signMemberChallenge } from "@t3tools/shared/memberIdentity";
import {
  buildThreadInviteUrl,
  COMMONS_SIGN_IN_CODE,
  isThreadInviteToken,
} from "@t3tools/shared/remote";
import { SIGN_IN_CALLBACK } from "@t3tools/shared/signInCallback";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { getMessages } from "gt-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { openCommonsWorkspace } from "../chatWorkspaceStorage";
import { offerAnotherDevice } from "../components/multiplayer/addDeviceOfferStorage";
import { takeSignInPath } from "../signInDestination";
import { betaPass } from "./betaPass";
import { signerLayer } from "./dpop";

type Stored = { alg: MemberAlgorithm; pair: CryptoKeyPair };
async function generate(): Promise<Stored> {
  for (const alg of ["mldsa65", "mldsa87", "es384"] as const) {
    try {
      const pair = await crypto.subtle.generateKey(memberAlgorithms[alg], false, [
        "sign",
        "verify",
      ]);
      if ("privateKey" in pair) return { alg, pair };
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "NotSupportedError")) throw error;
    }
  }
  throw new Error("No member key algorithm");
}

async function browserIdentity(): Promise<MemberIdentity> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("z3.member", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const read = (candidate?: Stored) =>
    new Promise<Stored | undefined>((resolve, reject) => {
      const tx = db.transaction("keys", candidate ? "readwrite" : "readonly");
      const store = tx.objectStore("keys");
      const request = store.get("identity");
      request.onsuccess = () => {
        if (!request.result && candidate) store.add(candidate, "identity");
      };
      tx.oncomplete = () => resolve(request.result ?? candidate);
      tx.onabort = () => reject(tx.error);
    });
  try {
    const stored = (await read()) ?? (await read(await generate()));
    if (!stored) throw new Error("Key storage failed");
    const { pair, alg } = stored;
    return {
      id: memberKeyId(alg, new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))),
      sign: (binding) => signMemberChallenge(alg, pair, binding),
    };
  } finally {
    db.close();
  }
}

const RETURN_KEY = "z3.member.pending";
const decodeReturn = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String, attempt: SignInAttempt })),
);
const readPending = () =>
  Option.getOrUndefined(decodeReturn(sessionStorage.getItem(RETURN_KEY) ?? ""));
let pendingReturn: ReturnType<typeof readBrowserReturn>;
export const browserReturn = () => pendingReturn;
function readBrowserReturn() {
  const response = window.location.href;
  const pending = readPending();
  return pending && readSignInReturn(response, pending.attempt) !== undefined
    ? { ...pending, response }
    : undefined;
}

/** Waits for the app's own link, and can be cancelled, as the app cannot see the browser close. */
async function waitForBrowser(url: string, attempt: SignInAttempt) {
  const { readLocalApi } = await import("~/localApi");
  const { requestConfirmDialog } = await import("../confirmDialog");
  const { title, detail, confirm, cancel } = signInWaiting(await getMessages());
  const open = async () => void (await readLocalApi()?.shell.openExternal(url));
  const over = new AbortController();
  const askMeanwhile = async () => {
    while (!over.signal.aborted) {
      const opensAgain = await requestConfirmDialog(detail, {
        title,
        confirmLabel: confirm,
        cancelLabel: cancel,
        signal: over.signal,
      });
      if (over.signal.aborted || opensAgain === undefined) return;
      if (!opensAgain) return over.abort();
      await open();
    }
  };
  const returned = openMemberCallback(url, open, attempt, over.signal);
  void askMeanwhile().catch(() => over.abort());
  return returned.finally(() => over.abort());
}

export const memberDevice = (): MemberDevice["Service"] => ({
  identity: async () => {
    const native = window.desktopBridge?.memberIdentity;
    if (!native) return browserIdentity();
    const key = await native(null);
    if (!key) return browserIdentity();
    return {
      id: key.id,
      sign: async (binding) => {
        const signed = await native(binding);
        if (!signed?.proof || signed.id !== key.id) throw new Error("Member identity changed");
        return signed.proof;
      },
    };
  },
  callback: window.desktopBridge ? SIGN_IN_CALLBACK : window.location.origin + "/pair",
  fetch: betaPass.fetch,
  ask: async (service) => {
    const { title, detail, confirm, cancel } = signInPrompt(service, await getMessages());
    // This file is part of the first script a page runs, which the dialog's imports would grow.
    const { requestConfirmDialog } = await import("../confirmDialog");
    return (
      (await requestConfirmDialog(detail, {
        title,
        confirmLabel: confirm,
        cancelLabel: cancel,
      })) ?? window.confirm(`${title}\n\n${detail}`)
    );
  },
  attest: async (url, attempt) => {
    // A page that signs in leaves for it, as `leavingDevice`.
    if (!window.desktopBridge) throw new Error("No way back to this page");
    return waitForBrowser(url, attempt);
  },
});

export const deviceLayer = Layer.sync(MemberDevice, memberDevice);

const readSigner = () =>
  Effect.runPromise(
    Effect.service(ManagedRelay.ManagedRelayDpopSigner).pipe(Effect.provide(signerLayer)),
  );

/** False when the person went back instead of leaving for the sign-in service. */
async function unlessBack<A, E>(work: Effect.Effect<A, E>, proceed: (value: A) => Promise<void>) {
  const exit = await Effect.runPromiseExit(work);
  if (Exit.isSuccess(exit)) await proceed(exit.value);
  else if (Cause.hasInterruptsOnly(exit.cause)) return false;
  else throw Cause.squash(exit.cause);
  return true;
}

/** Leaves this page for the sign-in service. The page it sends the browser back to goes on. */
const leavingDevice = (code: string): MemberDevice["Service"] => ({
  ...memberDevice(),
  attest: (url, attempt) => {
    sessionStorage.setItem(RETURN_KEY, JSON.stringify({ code, attempt }));
    window.location.assign(url);
    return new Promise<string>((_, reject) => {
      window.addEventListener("pageshow", ({ persisted }) => {
        // The browser kept this page while the person was away, and they went back to it.
        if (persisted) reject(new Error("Came back without signing in"));
      });
    });
  },
});

/** In place of a code, for someone who has been in this commons in this browser before. */
export const SIGN_IN_ONLY = "z3:sign-in";
export async function browserEnroll(
  code: string,
  resume?: ReturnType<typeof browserReturn>,
  commonsId?: EnvironmentId,
) {
  const signer = window.isSecureContext ? await readSigner() : undefined;
  return unlessBack(
    enrollMember({
      baseUrl: window.location.origin,
      code: code === SIGN_IN_ONLY ? COMMONS_SIGN_IN_CODE : code,
      signer,
      ...(resume ? { resume } : {}),
      device: leavingDevice(code),
    }),
    (result) => openSession(result, signer, code, resume, commonsId),
  );
}

async function openSession(
  result: MemberEnrollResponse,
  signer: Awaited<ReturnType<typeof readSigner>> | undefined,
  code: string,
  resume: ReturnType<typeof browserReturn>,
  commonsId?: EnvironmentId,
) {
  sessionStorage.removeItem(RETURN_KEY);
  const url = window.location.origin + "/api/auth/browser-session";
  const proof = signer
    ? await Effect.runPromise(signer.createProof({ method: "POST", url }))
    : undefined;
  const response = await betaPass.fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json", ...(proof ? { DPoP: proof } : {}) },
    body: JSON.stringify({ credential: result.pairingCredential }),
  });
  if (!response.ok) throw new Error("Pairing failed");
  const path = takeSignInPath();
  if (result.threadId !== undefined && resume) {
    window.location.replace(`/${resume.attempt.environmentId}/${result.threadId}`);
    return;
  }
  if (code !== SIGN_IN_ONLY) {
    const id = resume ? EnvironmentId.make(resume.attempt.environmentId) : commonsId;
    if (id && result.threadId === undefined) openCommonsWorkspace(id);
    offerAnotherDevice();
  }
  window.location.replace(path);
}

let finishing: Promise<boolean> | undefined;
/** Goes on with what this browser just came back with. It counts once, so this runs once. */
export const finishBrowserReturn = () =>
  pendingReturn && (finishing ??= browserEnroll(pendingReturn.code, pendingReturn));

/** Whether this page is back from the sign-in service. */
export const isBackFromSignIn = () => pendingReturn !== undefined;
/** So that a page shown again asks instead of failing the same way. */
export const forgetBrowserReturn = () => {
  pendingReturn = undefined;
  finishing = undefined;
};

/** Where a returned sign-in goes on, and can start again with the same link. */
const pageOf = (code: string) =>
  isThreadInviteToken(code)
    ? buildThreadInviteUrl(window.location.origin, code)
    : code === SIGN_IN_ONLY
      ? "/pair"
      : code === COMMONS_SIGN_IN_CODE
        ? "/pair?join=1"
        : memberPairingUrl(window.location.origin, code);

export function forwardBrowserReturn() {
  const { pathname, hash } = window.location;
  const isPair = /^\/pair\/?$/u.test(pathname);
  const params = new URLSearchParams(isPair ? hash.slice(1) : "");
  // `emailJwt` is for a page from before an update, which asked in another way.
  const isReturn = ["state", "code", "emailJwt"].some((name) => params.has(name));
  pendingReturn = isReturn && pathname === "/pair" ? readBrowserReturn() : undefined;
  // One that no sign-in of this tab started goes nowhere.
  if (isReturn)
    window.history.replaceState(null, "", pendingReturn ? pageOf(pendingReturn.code) : "/pair");
  // It may hold a link, which must not stay behind once it is of no use here.
  if (pendingReturn || !((readPending()?.attempt.expiresAtEpochMs ?? 0) > Date.now()))
    sessionStorage.removeItem(RETURN_KEY);
}
