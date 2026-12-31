import {
  MEMBER_CHALLENGE_PATH,
  MEMBER_CONFIRM_PATH,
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
import {
  isAppSignInCallback,
  SIGN_IN_CALLBACK,
  Z3_SIGN_IN_CALLBACK,
} from "@t3tools/shared/signInCallback";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { SignInService } from "./emailRule.ts";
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
    /** Says whose sign-in the browser is about to open. False when the person goes back. */
    ask: (service: SignInService) => Promise<boolean>;
    attest: (url: string, challenge: MemberChallenge) => Promise<string>;
    fetch: typeof fetch;
  }
>()("@t3tools/client-runtime/memberEnrollment/MemberDevice") {}

const callbacks = new Map<string, (url: string) => void>();
export function acceptMemberCallback(value: string) {
  if (!value.startsWith(`${SIGN_IN_CALLBACK}#`)) return false;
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
  { reason: Schema.optionalKey(Schema.Literal("app_not_accepted")) },
) {}
const decodeChallenge = Schema.decodeUnknownEffect(MemberChallenge);
const decodeResult = Schema.decodeUnknownEffect(MemberEnrollResponse);
const needsFactor = Schema.is(MemberFactorRequired);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const invalid = () => new MemberEnrollmentError({});
const isEnrollmentError = Schema.is(MemberEnrollmentError);
const asEnrollmentError = (error: unknown) => (isEnrollmentError(error) ? error : invalid());

/** Servers from before any app but Z3 could sign in leave the request out and say nothing else. */
const withoutEmail = ({ attesterUrl, attesterRequest }: MemberChallenge, callback: string) =>
  attesterUrl !== undefined &&
  attesterRequest === undefined &&
  isAppSignInCallback(callback) &&
  callback !== Z3_SIGN_IN_CALLBACK
    ? new MemberEnrollmentError({ reason: "app_not_accepted" })
    : invalid();

interface Conversation {
  readonly baseUrl: string;
  readonly device: MemberDevice["Service"];
  readonly environmentId?: string;
  /** What a browser came back with, whose page asked for the challenge before it left. */
  readonly resume?: { readonly challenge: MemberChallenge; readonly response: string };
}

const post = (
  { baseUrl, device }: Conversation,
  path: string,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
  credentials: RequestCredentials = "omit",
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await device.fetch(new URL(baseUrl).origin + path, {
        method: "POST",
        credentials,
        redirect: "error",
        signal,
        headers: { "content-type": "application/json", ...headers },
        body: encodeJson(body),
      });
      return { status: response.status, data: (await response.json()) as unknown };
    },
    catch: invalid,
  });

const askChallenge = Effect.fnUntraced(function* (input: Conversation, dpopJkt?: string) {
  const { device } = input;
  const challenge =
    input.resume?.challenge ??
    (yield* decodeChallenge(
      (yield* post(input, MEMBER_CHALLENGE_PATH, {
        callback: device.callback,
        device: device.label,
        ...(dpopJkt ? { dpopJkt } : {}),
      })).data,
    ));
  if (input.environmentId && challenge.environmentId !== input.environmentId)
    return yield* invalid();
  return challenge;
});

/** Without what could hide or reorder the text around it. The environment may send anything. */
const shownName = (name = "") =>
  [...name.replace(/\s+/gu, " ").replace(/\p{C}/gu, "").trim()].slice(0, 60).join("");

const RequestClaims = Schema.fromJsonString(
  Schema.Struct({
    envId: Schema.String,
    nonce: Schema.String,
    callback: Schema.String,
    jkt: Schema.String,
  }),
);
const decodeRequestClaims = Schema.decodeUnknownOption(RequestClaims);

/**
 * Whether this environment asked for this device. One could pass on the request that another gave
 * it, and use what its person confirms to get into that one as them.
 */
const isOwnRequest = (
  request: string,
  { environmentId, nonce }: MemberChallenge,
  callback: string,
  jkt: string,
) => {
  const payload = Result.getOrUndefined(Base64Url.decodeString(request.split(".")[1] ?? ""));
  const claims = Option.getOrUndefined(decodeRequestClaims(payload));
  return (
    claims?.jkt === jkt &&
    claims.envId === environmentId &&
    claims.nonce === nonce &&
    claims.callback === callback
  );
};

/**
 * Has the person confirm their email with the environment's sign-in service. Interrupts when they
 * go back instead, which is no failure to report.
 */
const confirmEmail = Effect.fnUntraced(function* (
  input: Conversation,
  challenge: MemberChallenge,
  jkt: string,
) {
  const { device } = input;
  const { attesterUrl = "", attesterRequest } = challenge;
  if (attesterRequest === undefined) return yield* withoutEmail(challenge, device.callback);
  if (
    !/^https:\/\/[^/?#@\\\s]+\/attest$/u.test(attesterUrl) ||
    !isOwnRequest(attesterRequest, challenge, device.callback, jkt)
  )
    return yield* invalid();
  const url = yield* Effect.try({ try: () => new URL(attesterUrl), catch: invalid });
  url.search = new URLSearchParams({ req: attesterRequest }).toString();
  let response = input.resume?.response;
  if (response === undefined) {
    const service = { name: shownName(challenge.attesterName), host: url.host };
    if (!(yield* Effect.tryPromise({ try: () => device.ask(service), catch: invalid })))
      return yield* Effect.interrupt;
    response = yield* Effect.tryPromise({
      try: () => device.attest(url.href, challenge),
      catch: invalid,
    });
  }
  const params = new URLSearchParams(new URL(response).hash.slice(1));
  const token = params.get("emailJwt");
  if (
    !response.startsWith(device.callback + "#") ||
    !token ||
    params.get("nonce") !== challenge.nonce
  )
    return yield* invalid();
  return token;
});

/** Confirms the email of someone who is in already, for the session they have. */
export const confirmMemberEmail = Effect.fn("MemberEnrollment.confirm")(function* <
  E = never,
  R = never,
>(
  input: Conversation & {
    readonly signer: ManagedRelayDpopSigner["Service"];
    /** Signs the request in at this URL. A page has its cookie instead. */
    readonly authorize?: (url: string) => Effect.Effect<Readonly<Record<string, string>>, E, R>;
  },
) {
  const { signer, authorize } = input;
  const url = new URL(input.baseUrl).origin + MEMBER_CONFIRM_PATH;
  const jkt = yield* signer.thumbprint;
  const challenge = yield* askChallenge(input, jkt);
  const emailJwt = yield* confirmEmail(input, challenge, jkt);
  const headers = authorize
    ? yield* authorize(url)
    : { DPoP: yield* signer.createProof({ method: "POST", url }) };
  const result = yield* post(
    input,
    MEMBER_CONFIRM_PATH,
    { challengeToken: challenge.challengeToken, emailJwt },
    headers,
    authorize ? "omit" : "same-origin",
  );
  if (result.status !== 200) return yield* invalid();
}, Effect.mapError(asEnrollmentError));

export const enrollMember = Effect.fn("MemberEnrollment.enroll")(function* (
  input: Conversation & {
    readonly code: string;
    readonly signer?: ManagedRelayDpopSigner["Service"] | undefined;
  },
) {
  const { device, signer, code } = input;
  const origin = new URL(input.baseUrl).origin;
  const dpopJkt = signer ? yield* signer.thumbprint : undefined;
  const challenge = yield* askChallenge(input, dpopJkt);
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
      input,
      MEMBER_ENROLL_PATH,
      { challengeToken: challenge.challengeToken, inviteToken, keyProof, emailJwt },
      proof ? { DPoP: proof } : {},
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
        return yield* code === COMMONS_SIGN_IN_CODE
          ? withoutEmail(challenge, device.callback)
          : invalid();
    }
  }
  if (!dpopJkt) return yield* invalid();
  const result = yield* submit(yield* confirmEmail(input, challenge, dpopJkt));
  if (result.status !== 200) return yield* invalid();
  return yield* decodeResult(result.data);
}, Effect.mapError(asEnrollmentError));
