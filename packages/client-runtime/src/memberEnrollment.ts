import {
  MEMBER_CHALLENGE_PATH,
  MEMBER_ENROLL_PATH,
  MemberChallenge,
  MemberEnrollResponse,
  MemberFactorRequired,
  NormalizedEmail,
  type MemberKeyProof,
  type MultiplayerAction,
} from "@t3tools/contracts/multiplayer";
import {
  memberKeyId,
  memberMessage,
  parseMemberKeys,
  type EnrollmentBinding,
} from "@t3tools/shared/memberIdentity";
import { COMMONS_SIGN_IN_CODE, isThreadInviteToken } from "@t3tools/shared/remote";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";
import type { ManagedRelayDpopSigner } from "./relay/managedRelay.ts";

export const isEnrollmentCode = (code: string) =>
  code === COMMONS_SIGN_IN_CODE ||
  code === "z3m_key" ||
  code === "z3m_email" ||
  /^z3[ei]_[A-Za-z0-9_-]{43}$/u.test(code) ||
  isThreadInviteToken(code);

export function memberInvitation(
  name: string,
  address: string,
  keys: string,
  link: boolean,
): MultiplayerAction | null {
  try {
    const email = address.trim() ? NormalizedEmail.make(address.trim().toLowerCase()) : null;
    const ids = keys.trim() ? parseMemberKeys(keys) : [];
    if (!email && !ids.length && !link) return null;
    return { type: "member.invite", name, email, keys: ids, link };
  } catch {
    return null;
  }
}

export interface MemberIdentity {
  id: string;
  sign: (binding: EnrollmentBinding) => Promise<MemberKeyProof>;
}

export function secureMemberIdentity(storage: {
  read: (key: string) => Promise<string | null | undefined>;
  write: (key: string, value: string) => Promise<void>;
  random: () => Uint8Array;
}) {
  let loading: Promise<MemberIdentity> | undefined;
  const load = async (): Promise<MemberIdentity> => {
    const { memberPqcSigner } = await import("@t3tools/shared/memberPqc");
    const name = "z3.member.mldsa65";
    let seed = await storage.read(name);
    if (!seed) {
      seed = Base64Url.encode(storage.random());
      await storage.write(name, seed);
    }
    const signer = memberPqcSigner(seed);
    return {
      id: memberKeyId("mldsa65", signer.spki),
      sign: async (binding) => ({
        alg: "mldsa65",
        spki: Base64Url.encode(signer.spki),
        signature: signer.sign(memberMessage(binding), storage.random()),
      }),
    };
  };
  return () =>
    (loading ??= load().catch((error) => {
      loading = undefined;
      throw error;
    }));
}

export class MemberDevice extends Context.Service<
  MemberDevice,
  {
    identity: () => Promise<MemberIdentity>;
    callback: string;
    label: string;
    attest: (url: string, challenge: MemberChallenge) => Promise<string>;
    fetch: typeof fetch;
  }
>()("@t3tools/client-runtime/memberEnrollment/MemberDevice") {}

const callbacks = new Map<string, (url: string) => void>();
export function acceptMemberCallback(value: string) {
  if (!value.startsWith("z3://attest#")) return false;
  const nonce = new URLSearchParams(new URL(value).hash.slice(1)).get("nonce");
  if (nonce) callbacks.get(nonce)?.(value);
  return true;
}

export function openMemberCallback(
  url: string,
  open: (url: string) => void | Promise<unknown>,
  expectedNonce?: string,
) {
  return new Promise<string>((resolve, reject) => {
    const nonce = expectedNonce ?? new URL(url).searchParams.get("nonce")!;
    const cleanup = () => {
      callbacks.delete(nonce);
      clearTimeout(timer);
    };
    const cancel = () => {
      cleanup();
      reject(new Error("Confirmation expired"));
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- The native URL callback outlives the open call and must be removed on timeout.
    const timer = setTimeout(cancel, 300000);
    callbacks.set(nonce, (value) => {
      cleanup();
      resolve(value);
    });
    Promise.resolve(open(url)).catch(cancel);
  });
}

export class MemberEnrollmentError extends Schema.TaggedError<MemberEnrollmentError>()(
  "MemberEnrollmentError",
  {},
) {}
const decodeChallenge = Schema.decodeUnknownEffect(MemberChallenge);
const decodeResult = Schema.decodeUnknownEffect(MemberEnrollResponse);
const needsFactor = Schema.is(MemberFactorRequired);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const invalid = () => new MemberEnrollmentError();

export const enrollMember = Effect.fn("MemberEnrollment.enroll")(function* (input: {
  baseUrl: string;
  code: string;
  device: MemberDevice["Service"];
  signer?: ManagedRelayDpopSigner["Service"] | undefined;
  environmentId?: string;
  resume?: { challenge: MemberChallenge; response: string };
}) {
  const { device, signer, code } = input;
  const origin = new URL(input.baseUrl).origin;
  const post = (path: string, body: unknown, proof?: string) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await device.fetch(origin + path, {
          method: "POST",
          credentials: "omit",
          redirect: "error",
          signal,
          headers: { "content-type": "application/json", ...(proof ? { DPoP: proof } : {}) },
          body: encodeJson(body),
        });
        return { status: response.status, data: (await response.json()) as unknown };
      },
      catch: invalid,
    });
  const dpopJkt = signer ? yield* signer.thumbprint : undefined;
  const challenge =
    input.resume?.challenge ??
    (yield* decodeChallenge(
      (yield* post(MEMBER_CHALLENGE_PATH, {
        callback: device.callback,
        device: device.label,
        ...(dpopJkt ? { dpopJkt } : {}),
      })).data,
    ));
  if (input.environmentId && challenge.environmentId !== input.environmentId)
    return yield* invalid();
  const inviteToken = code.startsWith("z3m_") ? undefined : code;
  if (!dpopJkt && (!inviteToken || !origin.startsWith("http:"))) return yield* invalid();
  // Someone invited to a thread is known by email alone, so no lasting key of theirs is sent.
  const needsEmail = code === "z3m_email" || code.startsWith("z3e_") || isThreadInviteToken(code);
  const keyProof =
    dpopJkt && !isThreadInviteToken(code)
      ? yield* Effect.tryPromise({
          try: async () =>
            (await device.identity()).sign({
              environmentId: challenge.environmentId,
              nonce: challenge.nonce,
              dpopJkt,
            }),
          catch: invalid,
        })
      : undefined;
  const submit = Effect.fnUntraced(function* (emailJwt?: string) {
    const proof = signer
      ? yield* signer.createProof({ method: "POST", url: origin + MEMBER_ENROLL_PATH })
      : undefined;
    return yield* post(
      MEMBER_ENROLL_PATH,
      { challengeToken: challenge.challengeToken, inviteToken, keyProof, emailJwt },
      proof,
    );
  });
  if (!input.resume && !needsEmail) {
    const canTryKey = code !== COMMONS_SIGN_IN_CODE || challenge.methods.includes("key");
    if (canTryKey) {
      const result = yield* submit();
      if (result.status === 200) return yield* decodeResult(result.data);
      const canFallbackToEmail =
        code === COMMONS_SIGN_IN_CODE &&
        challenge.methods.includes("email") &&
        challenge.attesterUrl !== undefined &&
        challenge.attesterRequest !== undefined;
      if (!canFallbackToEmail && (!needsFactor(result.data) || result.data.required !== "email"))
        return yield* invalid();
    }
  }
  if (
    !dpopJkt ||
    !challenge.attesterUrl ||
    !challenge.attesterUrl.startsWith("https://") ||
    !challenge.attesterRequest
  )
    return yield* invalid();
  const url = new URL(challenge.attesterUrl);
  url.search = new URLSearchParams({ req: challenge.attesterRequest }).toString();
  const response =
    input.resume?.response ??
    (yield* Effect.tryPromise({ try: () => device.attest(url.href, challenge), catch: invalid }));
  const params = new URLSearchParams(new URL(response).hash.slice(1));
  const token = params.get("emailJwt");
  if (
    !response.startsWith(device.callback + "#") ||
    !token ||
    params.get("nonce") !== challenge.nonce
  )
    return yield* invalid();
  const result = yield* submit(token);
  if (result.status !== 200) return yield* invalid();
  return yield* decodeResult(result.data);
}, Effect.mapError(invalid));
