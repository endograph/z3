import {
  confirmMemberEmail,
  enrollMember,
  MemberDevice,
  openMemberCallback,
  type MemberIdentity,
} from "@t3tools/client-runtime/member-enrollment";
import { signInPrompt } from "@t3tools/client-runtime/email-rule";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import {
  MemberChallenge,
  type MemberAlgorithm,
  type MemberEnrollResponse,
} from "@t3tools/contracts/multiplayer";
import { memberAlgorithms, memberKeyId, signMemberChallenge } from "@t3tools/shared/memberIdentity";
import { buildThreadInviteUrl, isThreadInviteToken } from "@t3tools/shared/remote";
import { SIGN_IN_CALLBACK } from "@t3tools/shared/signInCallback";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { getMessages } from "gt-react";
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
const ReturnState = Schema.fromJsonString(
  Schema.Struct({ code: Schema.String, challenge: MemberChallenge }),
);
const decodeReturn = Schema.decodeOption(ReturnState);
let pendingReturn: ReturnType<typeof readBrowserReturn>;
export const browserReturn = () => pendingReturn;
function readBrowserReturn() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (!params.has("emailJwt")) return;
  const response = window.location.href;
  const stored = sessionStorage.getItem(RETURN_KEY);
  if (!stored) return;
  const state = decodeReturn(stored);
  if (state._tag === "Some" && state.value.challenge.nonce === params.get("nonce"))
    return { ...state.value, response };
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
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Fixed client product name sent to the external attester.
  label: window.desktopBridge ? "Z3-Desktop" : "Z3-Web",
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
  attest: async (url, challenge) => {
    if (window.desktopBridge)
      return openMemberCallback(
        url,
        async (value) => {
          const { readLocalApi } = await import("~/localApi");
          await readLocalApi()?.shell.openExternal(value);
        },
        challenge.nonce,
      );
    const channel = new BroadcastChannel("z3.member." + challenge.nonce);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        channel.close();
        reject(new Error("Expired"));
      }, 300000);
      channel.onmessage = (event) => {
        clearTimeout(timer);
        channel.close();
        resolve(event.data);
      };
      window.open(url, "_blank", "noopener,noreferrer");
    });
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
  attest: (url, challenge) => {
    sessionStorage.setItem(RETURN_KEY, JSON.stringify({ code, challenge }));
    window.location.assign(url);
    return new Promise<string>(() => {});
  },
});

/** In place of a code, for someone who is in and only confirms their email. */
const CONFIRM_ONLY = "z3:confirm-email";
export const isConfirmingEmail = () => pendingReturn?.code === CONFIRM_ONLY;

export async function browserConfirmEmail(resume?: ReturnType<typeof browserReturn>) {
  return unlessBack(
    confirmMemberEmail({
      baseUrl: window.location.origin,
      signer: await readSigner(),
      device: leavingDevice(CONFIRM_ONLY),
      ...(resume ? { resume } : {}),
    }),
    async () => window.location.replace(takeSignInPath()),
  );
}
export async function browserEnroll(code: string, resume: ReturnType<typeof browserReturn>) {
  const signer = window.isSecureContext ? await readSigner() : undefined;
  return unlessBack(
    enrollMember({
      baseUrl: window.location.origin,
      code,
      signer,
      ...(resume ? { resume } : {}),
      device: leavingDevice(code),
    }),
    (result) => openSession(result, signer, resume),
  );
}

async function openSession(
  result: MemberEnrollResponse,
  signer: Awaited<ReturnType<typeof readSigner>> | undefined,
  resume: ReturnType<typeof browserReturn>,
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
    window.location.replace(`/${resume.challenge.environmentId}/${result.threadId}`);
    return;
  }
  offerAnotherDevice();
  window.location.replace(path);
}

let finishing: Promise<boolean> | undefined;
/** Goes on with the email this browser just confirmed. A confirmation counts once, so this runs once. */
export const finishBrowserReturn = () =>
  pendingReturn && (finishing ??= browserEnroll(pendingReturn.code, pendingReturn));

export const finishBrowserConfirm = () => {
  if (!isConfirmingEmail() || finishing) return finishing;
  finishing = browserConfirmEmail(pendingReturn).catch((error: unknown) => {
    // Without it, a page loaded again would ask instead of failing the same way.
    pendingReturn = undefined;
    throw error;
  });
  return finishing;
};

export function forwardBrowserReturn() {
  if (window.location.pathname !== "/pair") return;
  pendingReturn = readBrowserReturn();
  if (pendingReturn) {
    sessionStorage.removeItem(RETURN_KEY);
    window.history.replaceState(
      null,
      "",
      isThreadInviteToken(pendingReturn.code)
        ? buildThreadInviteUrl(window.location.origin, pendingReturn.code)
        : isConfirmingEmail()
          ? "/pair"
          : "/pair?join=1",
    );
    return;
  }
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (!params.has("emailJwt") || !params.get("nonce")) return;
  const channel = new BroadcastChannel("z3.member." + params.get("nonce"));
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is origin-scoped and has no targetOrigin argument.
  channel.postMessage(window.location.href);
  channel.close();
  window.history.replaceState(null, "", "/pair");
  window.close();
}
