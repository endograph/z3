import {
  MEMBER_CHALLENGE_PATH,
  MEMBER_CONFIRM_PATH,
  MEMBER_ENROLL_PATH,
  MEMBER_SIGN_IN_FINISH_PATH,
  MEMBER_SIGN_IN_START_PATH,
  MemberChallenge,
  MemberEnrollResponse,
  MemberFactorRequired,
  MemberSignInRefusal,
  MemberSignInRefusalReason,
  MemberSignInStart,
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
  isSignInReturn,
  SIGN_IN_CALLBACK,
  Z3_SIGN_IN_CALLBACK,
} from "@t3tools/shared/signInCallback";
import * as Clock from "effect/Clock";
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

/** A sign-in started at a commons with its own service, until the browser is back from there. */
export const SignInAttempt = Schema.Struct({
  state: Schema.String,
  /** The thumbprint of this device's key, which alone may have started it. */
  jkt: Schema.String,
  environmentId: Schema.String,
  origin: Schema.String,
  callback: Schema.String,
  expiresAtEpochMs: Schema.Number,
});
export type SignInAttempt = typeof SignInAttempt.Type;

export class MemberDevice extends Context.Service<
  MemberDevice,
  {
    identity: () => Promise<MemberIdentity>;
    callback: string;
    label: string;
    /** Says whose sign-in the browser is about to open. False when the person goes back. */
    ask: (service: SignInService) => Promise<boolean>;
    /** Opens the browser and settles with the address it came back to. */
    attest: (url: string, pending: MemberChallenge | SignInAttempt) => Promise<string>;
    fetch: typeof fetch;
  }
>()("@t3tools/client-runtime/memberEnrollment/MemberDevice") {}

/** How long servers wait for a sign-in to come back. */
const SIGN_IN_ATTEMPT_MS = 300_000;

/**
 * What a return says about exactly this attempt. Undefined for any other, which goes nowhere: a
 * commons can hand its people a sign-in that it started itself at another one, to get in there as
 * them. Only the key in the return tells, as the commons that made the state puts it there.
 */
export function readSignInReturn(value: string, attempt: SignInAttempt) {
  if (!value.startsWith(`${attempt.callback}#`)) return undefined;
  const params = new URLSearchParams(value.slice(attempt.callback.length + 1));
  const isOnly = (name: string, expected: string) => {
    const values = params.getAll(name);
    return values.length === 1 && values[0] === expected;
  };
  if (params.has("emailJwt") || !isOnly("state", attempt.state) || !isOnly("key", attempt.jkt))
    return undefined;
  const error = params.get("error");
  const code = params.get("code");
  if (error !== null) return { error };
  return code ? { code } : undefined;
}

/** Whether the browser brought back what this sign-in waits for. */
function isReturnOf(value: string, pending: MemberChallenge | SignInAttempt) {
  if ("state" in pending) return readSignInReturn(value, pending) !== undefined;
  if (!value.startsWith(`${SIGN_IN_CALLBACK}#`)) return false;
  const params = new URLSearchParams(value.slice(SIGN_IN_CALLBACK.length + 1));
  return (
    params.get("nonce") === pending.nonce && Boolean(params.get("emailJwt")) && !params.has("state")
  );
}

const waiting = new Set<{
  readonly pending: MemberChallenge | SignInAttempt;
  readonly settle: (url: string) => void;
}>();
/** True for every return to this app, also one that no sign-in here waits for. */
export function acceptMemberCallback(value: string) {
  if (!isSignInReturn(value)) return false;
  for (const { pending, settle } of waiting) if (isReturnOf(value, pending)) settle(value);
  return true;
}

export function openMemberCallback(
  url: string,
  open: (url: string) => void | Promise<unknown>,
  pending: MemberChallenge | SignInAttempt,
  signal?: AbortSignal,
) {
  return new Promise<string>((resolve, reject) => {
    const cleanup = () => {
      signal?.removeEventListener("abort", cancel);
      waiting.delete(waiter);
      clearTimeout(timer);
    };
    const cancel = () => {
      cleanup();
      reject(new Error("Confirmation expired"));
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- The native URL callback outlives the open call and must be removed on timeout.
    const timer = setTimeout(cancel, SIGN_IN_ATTEMPT_MS);
    signal?.addEventListener("abort", cancel);
    const waiter = {
      pending,
      settle: (value: string) => {
        cleanup();
        resolve(value);
      },
    };
    waiting.add(waiter);
    Promise.resolve(open(url)).catch(cancel);
  });
}

export class MemberEnrollmentError extends Schema.TaggedError<MemberEnrollmentError>()(
  "MemberEnrollmentError",
  {
    reason: Schema.optionalKey(
      Schema.Literals([
        "app_not_accepted",
        // The rest only at a commons with its own sign-in service.
        ...MemberSignInRefusalReason.literals,
        "declined",
        "not_finished",
        "unreachable",
      ]),
    ),
  },
) {}
export type SignInFailure = Exclude<
  NonNullable<MemberEnrollmentError["reason"]>,
  "app_not_accepted"
>;
const decodeChallenge = Schema.decodeUnknownEffect(MemberChallenge);
const decodeResult = Schema.decodeUnknownEffect(MemberEnrollResponse);
const decodeStart = Schema.decodeUnknownEffect(MemberSignInStart);
const isRefusal = Schema.is(MemberSignInRefusal);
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
  readonly resume?:
    | { readonly challenge: MemberChallenge; readonly response: string }
    | { readonly attempt: SignInAttempt; readonly response: string };
}

const post = (
  { baseUrl, device }: Conversation,
  path: string,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
  credentials: NonNullable<RequestInit["credentials"]> = "omit",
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
    (input.resume && "challenge" in input.resume ? input.resume.challenge : undefined) ??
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

const signInFailure = (reason: SignInFailure) => new MemberEnrollmentError({ reason });
/** Says nothing of what the answer was, as it may hold what signs someone in. */
const unusable = () => signInFailure("unavailable");

const isOpenable = (url: URL) =>
  url.protocol === "https:" && url.username === "" && url.password === "";

/** Signs in at the service that the owner of this commons chose. */
const signInAtCommons = Effect.fnUntraced(function* (
  input: Conversation,
  environmentId: string,
  signer: ManagedRelayDpopSigner["Service"] | undefined,
) {
  const { device } = input;
  const origin = new URL(input.baseUrl).origin;
  // A page returns to itself, so the commons takes only its own.
  if (!signer || !(isAppSignInCallback(device.callback) || device.callback === `${origin}/pair`))
    return yield* signInFailure("wrong_address");
  const jkt = yield* signer.thumbprint;
  const send = Effect.fnUntraced(function* (path: string, body: unknown) {
    const proof = yield* signer.createProof({ method: "POST", url: origin + path });
    const { status, data } = yield* post(input, path, body, { DPoP: proof }).pipe(
      Effect.mapError(() => signInFailure("unreachable")),
    );
    if (status === 200) return data;
    return yield* signInFailure(isRefusal(data) ? data.reason : "unavailable");
  });
  let returned = input.resume && "attempt" in input.resume ? input.resume : undefined;
  if (returned === undefined) {
    const { url: address, state } = yield* decodeStart(
      yield* send(MEMBER_SIGN_IN_START_PATH, { callback: device.callback }),
    ).pipe(Effect.mapError(unusable));
    const url = yield* Effect.try({ try: () => new URL(address), catch: unusable });
    if (!isOpenable(url)) return yield* unusable();
    const attempt: SignInAttempt = {
      state,
      jkt,
      environmentId,
      origin,
      callback: device.callback,
      expiresAtEpochMs: (yield* Clock.currentTimeMillis) + SIGN_IN_ATTEMPT_MS,
    };
    const service = { name: "", host: url.host, commons: new URL(origin).host };
    if (!(yield* Effect.tryPromise({ try: () => device.ask(service), catch: invalid })))
      return yield* Effect.interrupt;
    const response = yield* Effect.tryPromise({
      try: () => device.attest(url.href, attempt),
      catch: () => signInFailure("not_finished"),
    });
    returned = { attempt, response };
  }
  const { attempt, response } = returned;
  if ((yield* Clock.currentTimeMillis) >= attempt.expiresAtEpochMs)
    return yield* signInFailure("expired");
  const isOurs =
    attempt.origin === origin && attempt.environmentId === environmentId && attempt.jkt === jkt;
  const answer = isOurs ? readSignInReturn(response, attempt) : undefined;
  if (answer === undefined) return yield* signInFailure("not_finished");
  if (answer.code === undefined)
    return yield* signInFailure(
      answer.error === "access_denied" || answer.error.endsWith("_required")
        ? "declined"
        : "unavailable",
    );
  const { code } = answer;
  return yield* decodeResult(
    yield* send(MEMBER_SIGN_IN_FINISH_PATH, { code, state: attempt.state }),
  ).pipe(Effect.mapError(unusable));
});

export const enrollMember = Effect.fn("MemberEnrollment.enroll")(function* (
  input: Conversation & {
    readonly code: string;
    readonly signer?: ManagedRelayDpopSigner["Service"] | undefined;
  },
) {
  const { device, signer, code } = input;
  const origin = new URL(input.baseUrl).origin;
  if (input.resume && "attempt" in input.resume)
    return yield* signInAtCommons(
      input,
      input.environmentId ?? input.resume.attempt.environmentId,
      signer,
    );
  const dpopJkt = signer ? yield* signer.thumbprint : undefined;
  const challenge = yield* askChallenge(input, dpopJkt);
  if (challenge.ownSignIn) return yield* signInAtCommons(input, challenge.environmentId, signer);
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
