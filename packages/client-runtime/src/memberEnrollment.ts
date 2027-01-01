import {
  MEMBER_CHALLENGE_PATH,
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
import { isAppSignInCallback, isSignInReturn } from "@t3tools/shared/signInCallback";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";
import type { ManagedRelayDpopSigner } from "./relay/managedRelay.ts";

const isOneTimeLink = (code: string) => /^z3[ei]_[A-Za-z0-9_-]{43}$/u.test(code);

export const isEnrollmentCode = (code: string) =>
  code === COMMONS_SIGN_IN_CODE ||
  // From links that older servers made.
  code === "z3m_key" ||
  code === "z3m_email" ||
  isOneTimeLink(code) ||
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

/** What to ask someone before the browser opens the service that checks their email. */
export interface SignInService {
  readonly host: string;
  /** The address of the commons or server they sign in to. */
  readonly commons: string;
  /** They just did, and it turned out that their key has to go with it. */
  readonly isAgain: boolean;
}

/** A started sign-in, until the browser is back from the service. */
export const SignInAttempt = Schema.Struct({
  state: Schema.String,
  /** What a key signs to go with this sign-in. */
  attempt: Schema.String,
  /** The thumbprint of this device's key, which alone may have started it. */
  jkt: Schema.String,
  environmentId: Schema.String,
  origin: Schema.String,
  callback: Schema.String,
  expiresAtEpochMs: Schema.Number,
  /** The one-time link or thread invitation that goes with it. */
  inviteToken: Schema.optionalKey(Schema.String),
  /** Whether this device's key goes with it, or is unknown there. Absent before either is clear. */
  key: Schema.optionalKey(Schema.Literals(["sent", "unknown"])),
});
export type SignInAttempt = typeof SignInAttempt.Type;

export class MemberDevice extends Context.Service<
  MemberDevice,
  {
    identity: () => Promise<MemberIdentity>;
    callback: string;
    /** Says whose sign-in the browser is about to open. False when the person goes back. */
    ask: (service: SignInService) => Promise<boolean>;
    /** Opens the browser and settles with the address it came back to. */
    attest: (url: string, attempt: SignInAttempt) => Promise<string>;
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
  if (!isOnly("state", attempt.state) || !isOnly("key", attempt.jkt)) return undefined;
  const error = params.get("error");
  const code = params.get("code");
  if (error !== null) return { error };
  return code ? { code } : undefined;
}

const waiting = new Set<{
  readonly attempt: SignInAttempt;
  readonly settle: (url: string) => void;
}>();
/** True for every return to this app, also one that no sign-in here waits for. */
export function acceptMemberCallback(value: string) {
  if (!isSignInReturn(value)) return false;
  for (const { attempt, settle } of waiting)
    if (readSignInReturn(value, attempt) !== undefined) settle(value);
  return true;
}

export function openMemberCallback(
  url: string,
  open: (url: string) => void | Promise<unknown>,
  attempt: SignInAttempt,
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
      reject(new Error("Sign-in expired"));
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- The native URL callback outlives the open call and must be removed on timeout.
    const timer = setTimeout(cancel, SIGN_IN_ATTEMPT_MS);
    signal?.addEventListener("abort", cancel);
    const waiter = {
      attempt,
      settle: (value: string) => {
        cleanup();
        resolve(value);
      },
    };
    waiting.add(waiter);
    Promise.resolve(open(url)).catch(cancel);
  });
}

const SignInFailure = Schema.Literals([
  ...MemberSignInRefusalReason.literals,
  /** The service itself said no. */
  "declined",
  "not_finished",
  "unreachable",
  /** The server is from before emails were checked this way. */
  "outdated",
  /** An email is needed, and the server has no service that checks one. */
  "no_service",
]);
export type SignInFailure = typeof SignInFailure.Type;
export class MemberEnrollmentError extends Schema.TaggedError<MemberEnrollmentError>()(
  "MemberEnrollmentError",
  { reason: Schema.optionalKey(SignInFailure) },
) {}
const decodeChallenge = Schema.decodeUnknownEffect(MemberChallenge);
const decodeResult = Schema.decodeUnknownEffect(MemberEnrollResponse);
const decodeStart = Schema.decodeUnknownEffect(MemberSignInStart);
const isRefusal = Schema.is(MemberSignInRefusal);
const needsFactor = Schema.is(MemberFactorRequired);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const invalid = () => new MemberEnrollmentError({});
const failed = (reason: SignInFailure) => new MemberEnrollmentError({ reason });
const isEnrollmentError = Schema.is(MemberEnrollmentError);
/** Says nothing of what an answer was, as it may hold what signs someone in. */
const unusable = () => failed("unavailable");

interface Conversation {
  readonly baseUrl: string;
  readonly device: MemberDevice["Service"];
  readonly signer?: ManagedRelayDpopSigner["Service"] | undefined;
}

const post = Effect.fnUntraced(function* (
  { baseUrl, device, signer }: Conversation,
  path: string,
  body: unknown,
) {
  const url = new URL(baseUrl).origin + path;
  const proof = signer ? yield* signer.createProof({ method: "POST", url }) : undefined;
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await device.fetch(url, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        signal,
        headers: { "content-type": "application/json", ...(proof ? { DPoP: proof } : {}) },
        body: encodeJson(body),
      });
      const data: unknown = await response.json().catch(() => undefined);
      return { status: response.status, data };
    },
    catch: () => failed("unreachable"),
  });
});

const signWithKey = ({ device }: Conversation, binding: EnrollmentBinding) =>
  Effect.tryPromise({
    try: async () => (await device.identity()).sign(binding),
    catch: invalid,
  });

const isOpenable = (url: URL) =>
  url.protocol === "https:" && url.username === "" && url.password === "";

/** Opens the service in the browser. Interrupts when the person goes back instead. */
const openSignIn = Effect.fnUntraced(function* (
  input: Conversation,
  kept: Pick<SignInAttempt, "environmentId" | "inviteToken" | "key">,
  isAgain = false,
) {
  const { device, signer } = input;
  const origin = new URL(input.baseUrl).origin;
  // A page returns to itself, so the environment takes only its own.
  if (!signer || !(isAppSignInCallback(device.callback) || device.callback === `${origin}/pair`))
    return yield* failed("wrong_address");
  const { status, data } = yield* post(input, MEMBER_SIGN_IN_START_PATH, {
    callback: device.callback,
  });
  // One kind of older server has no such path, and the other names no attempt.
  if (status === 404 || (status === 200 && !Object.hasOwn(Object(data), "attempt")))
    return yield* failed("outdated");
  if (status !== 200) return yield* failed(isRefusal(data) ? data.reason : "unavailable");
  const started = yield* decodeStart(data).pipe(Effect.mapError(unusable));
  const url = yield* Effect.try({ try: () => new URL(started.url), catch: unusable });
  if (!isOpenable(url)) return yield* unusable();
  const attempt: SignInAttempt = {
    ...kept,
    state: started.state,
    attempt: started.attempt,
    jkt: yield* signer.thumbprint,
    origin,
    callback: device.callback,
    expiresAtEpochMs: (yield* Clock.currentTimeMillis) + SIGN_IN_ATTEMPT_MS,
  };
  const service = { host: url.host, commons: new URL(origin).host, isAgain };
  if (!(yield* Effect.tryPromise({ try: () => device.ask(service), catch: invalid })))
    return yield* Effect.interrupt;
  const response = yield* Effect.tryPromise({
    try: () => device.attest(url.href, attempt),
    catch: () => failed("not_finished"),
  });
  return { attempt, response };
});

/** Hands what the browser came back with to the environment that started the sign-in. */
const finishSignIn = Effect.fnUntraced(function* (
  input: Conversation,
  { attempt, response }: { readonly attempt: SignInAttempt; readonly response: string },
) {
  const { environmentId, inviteToken, key, state } = attempt;
  if ((yield* Clock.currentTimeMillis) >= attempt.expiresAtEpochMs) return yield* failed("expired");
  const dpopJkt = input.signer && (yield* input.signer.thumbprint);
  const isOurs = attempt.origin === new URL(input.baseUrl).origin && attempt.jkt === dpopJkt;
  const answer = isOurs ? readSignInReturn(response, attempt) : undefined;
  if (answer === undefined) return yield* failed("not_finished");
  if (answer.code === undefined)
    return yield* failed(
      answer.error === "access_denied" || answer.error.endsWith("_required")
        ? "declined"
        : "unavailable",
    );
  const binding = { environmentId, nonce: attempt.attempt, dpopJkt: attempt.jkt };
  const keyProof = key === "sent" ? yield* signWithKey(input, binding) : undefined;
  const { code } = answer;
  const body = { code, state, inviteToken, keyProof };
  const { status, data } = yield* post(input, MEMBER_SIGN_IN_FINISH_PATH, body);
  if (status !== 200) return yield* failed(isRefusal(data) ? data.reason : "unavailable");
  return yield* decodeResult(data).pipe(Effect.mapError(unusable));
});

const signInWithEmail = Effect.fnUntraced(function* (
  input: Conversation & { readonly resume?: Parameters<typeof finishSignIn>[1] },
  kept: Pick<SignInAttempt, "environmentId" | "inviteToken" | "key">,
) {
  const returned = input.resume ?? (yield* openSignIn(input, kept));
  return yield* finishSignIn(input, returned).pipe(
    Effect.catchIf(
      (error) =>
        isEnrollmentError(error) &&
        error.reason === "key_required" &&
        returned.attempt.key === undefined,
      // A code counts once, so the key needs a sign-in of its own.
      () =>
        openSignIn(input, { ...kept, key: "sent" }, true).pipe(
          Effect.flatMap((again) => finishSignIn(input, again)),
        ),
    ),
  );
});

/**
 * Lets this device in with what `code` stands for: a one-time link or a thread invitation, or
 * otherwise this device's key. Whoever needs an email for it signs in with that in the browser.
 */
export const enrollMember = Effect.fn("MemberEnrollment.enroll")(
  function* (
    input: Conversation & {
      readonly code: string;
      /** The environment that has to answer. */
      readonly environmentId?: string;
      /** What a browser came back with, whose page started the sign-in before it left. */
      readonly resume?: { readonly attempt: SignInAttempt; readonly response: string };
    },
  ) {
    const { code, resume, signer } = input;
    const expected = input.environmentId;
    if (resume) {
      if (expected !== undefined && resume.attempt.environmentId !== expected)
        return yield* failed("not_finished");
      return yield* signInWithEmail(input, resume.attempt);
    }
    const asked = yield* post(input, MEMBER_CHALLENGE_PATH, {});
    const isInvitation = isThreadInviteToken(code);
    // A server that invites nobody to a thread any more answers nobody.
    if (asked.status === 403 && isInvitation) return yield* failed("link_invalid");
    const challenge = yield* decodeChallenge(asked.data);
    const { environmentId, methods, nonce } = challenge;
    if (expected !== undefined && environmentId !== expected) return yield* invalid();
    // There the account alone says who someone is, also where an old link named them.
    if (challenge.ownSignIn) return yield* signInWithEmail(input, { environmentId });

    const withEmail = (kept: Pick<SignInAttempt, "inviteToken" | "key">) =>
      methods.includes("email")
        ? signInWithEmail(input, { environmentId, ...kept })
        : Effect.fail(failed("no_service"));
    if (isInvitation) return yield* withEmail({ inviteToken: code });
    const link = isOneTimeLink(code) ? { inviteToken: code } : {};
    if (!signer && !(link.inviteToken && new URL(input.baseUrl).protocol === "http:"))
      return yield* failed("wrong_address");
    const dpopJkt = signer && (yield* signer.thumbprint);
    const { status, data } = yield* post(input, MEMBER_ENROLL_PATH, {
      challengeToken: challenge.challengeToken,
      ...link,
      keyProof: dpopJkt && (yield* signWithKey(input, { environmentId, nonce, dpopJkt })),
    });
    if (status === 200) return yield* decodeResult(data);
    if (needsFactor(data))
      return yield* data.required === "email"
        ? withEmail({ ...link, key: "sent" })
        : Effect.fail(failed("key_required"));
    if (link.inviteToken === undefined && methods.includes("email"))
      return yield* withEmail({ key: "unknown" });
    return yield* code.startsWith("z3e_") ? failed("link_invalid") : invalid();
  },
  Effect.mapError((error) => (isEnrollmentError(error) ? error : invalid())),
);
