import { sha256 } from "@noble/hashes/sha2";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { verifyDpopProof } from "./dpop.ts";
import { memberPqcVerifier } from "./memberPqc.ts";

export const BETA_PASS_TYP = "z3-beta-pass+jwt";
/** The request of a web page, signed by the environment that serves it. */
export const BETA_PASS_REQUEST_TYP = "z3-beta-pass-request+jwt";
export const BETA_PASS_COMMONS_AUDIENCE = "z3-commons";
/** Opens the app for a store reviewer. No commons accepts it. */
export const BETA_PASS_APP_AUDIENCE = "z3-app";
export const BETA_PASS_LIFETIME_SECONDS = 72 * 3600;
/** How long a device stays signed in without renewing its pass, and at most. */
export const BETA_RENEWAL_IDLE_SECONDS = 30 * 24 * 3600;
export const BETA_RENEWAL_ABSOLUTE_SECONDS = 90 * 24 * 3600;
export const BETA_PASS_NATIVE_CALLBACK = "z3://attest";
/** A request shows its pass here, whatever else signs the request in. */
export const BETA_PASS_HEADER = "x-z3-beta-pass";
/** A DPoP proof from the pass's key for this request, with the pass as its access token. */
export const BETA_PASS_PROOF_HEADER = "x-z3-beta-proof";
/** Shows a pass for the session that signs the request in. */
export const BETA_PASS_PATH = "/api/auth/beta-pass";
/** Asks a commons to sign a sign-in request for the page it serves. */
export const BETA_SIGN_IN_PATH = "/api/auth/beta-sign-in";

const CLOCK_SKEW_SECONDS = 60;
const REQUEST_LIFETIME_SECONDS = 300;
const Thumbprint = Schema.String.check(Schema.isPattern(/^[\w-]{43}$/u));

const Header = Schema.Struct({
  alg: Schema.Literal("ML-DSA-65"),
  typ: Schema.Literal(BETA_PASS_TYP),
  kid: Schema.String,
});
const Claims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.String,
  /** Thumbprint of the environment's key, on a pass for one environment. */
  env_key: Schema.optionalKey(Schema.String),
  cnf: Schema.Struct({ jkt: Thumbprint }),
  iat: Schema.Int,
  exp: Schema.Int,
});
export type BetaPassClaims = typeof Claims.Type;

const Device = Schema.String.check(Schema.isPattern(/^[\p{L}\p{N} ._()-]{1,64}$/u));
export const BetaSignInRequest = Schema.Struct({ nonce: Thumbprint, device: Device });
export type BetaSignInRequest = typeof BetaSignInRequest.Type;

/** What an installed app asks for. Its device key signs all of it, as a DPoP proof's `ath`. */
const NativeRequest = Schema.Struct({
  callback: Schema.Literal(BETA_PASS_NATIVE_CALLBACK),
  nonce: Thumbprint,
  device: Device,
  iat: Schema.Int,
  exp: Schema.Int,
});

const segment = <A>(schema: Schema.Codec<A, string>) => {
  const decode = Schema.decodeUnknownOption(schema);
  return (value: string) =>
    Option.flatMap(Result.getSuccess(Base64Url.decodeString(value)), (text) => decode(text));
};
const decodeHeader = segment(Schema.fromJsonString(Header));
const decodeClaims = segment(Schema.fromJsonString(Claims));
const NativeRequestJson = Schema.fromJsonString(NativeRequest);
const decodeNativeRequest = segment(NativeRequestJson);
const encodeNativeRequest = Schema.encodeSync(NativeRequestJson);

export interface BetaPassIssuer {
  readonly issuer: string;
  readonly keys: ReadonlyMap<string, ReturnType<typeof memberPqcVerifier>>;
}

/**
 * The issuer a build pins: its HTTPS origin and one or two public PEMs in one string, the key in
 * use and an offline spare. Undefined without either value, which leaves the gate off. Throws on
 * values that are set and wrong.
 */
export function betaPassIssuer(issuer: string, pems: string): BetaPassIssuer | undefined {
  if (issuer.trim() === "" && pems.trim() === "") return undefined;
  const url = new URL(issuer.trim());
  const keys = [
    ...pems
      .replace(/\\n/gu, "\n")
      .matchAll(/-----BEGIN PUBLIC KEY-----([^-]+)-----END PUBLIC KEY-----/gu),
  ].map((match) => {
    const spki = Result.getOrThrow(Base64.decode(match[1]!.replace(/\s+/gu, "")));
    const key = memberPqcVerifier(spki);
    const kid = Base64Url.encode(sha256(new TextEncoder().encode(JSON.stringify(key.jwk))));
    return [kid, key] as const;
  });
  if (url.protocol !== "https:" || url.pathname !== "/" || keys.length < 1 || keys.length > 2)
    throw new Error("Invalid beta pass issuer");
  return { issuer: url.origin, keys: new Map(keys) };
}

/** A pass this issuer signed that is valid now, or undefined. Callers check the audience and key. */
export function readBetaPass(
  pinned: BetaPassIssuer,
  token: string,
  nowEpochSeconds: number,
): BetaPassClaims | undefined {
  const parts = token.split(".");
  if (token.length > 8192 || parts.length !== 3) return undefined;
  const [head, body, signature] = parts as [string, string, string];
  const header = decodeHeader(head);
  const claims = decodeClaims(body);
  const signed = Result.getSuccess(Base64Url.decode(signature));
  if (Option.isNone(header) || Option.isNone(claims) || Option.isNone(signed)) return undefined;
  const key = pinned.keys.get(header.value.kid);
  if (!key?.verify(new TextEncoder().encode(`${head}.${body}`), signed.value)) return undefined;
  const { iss, aud, iat, exp } = claims.value;
  return iss === pinned.issuer &&
    iat <= nowEpochSeconds + CLOCK_SKEW_SECONDS &&
    exp > nowEpochSeconds &&
    (aud === BETA_PASS_APP_AUDIENCE || exp <= iat + BETA_PASS_LIFETIME_SECONDS)
    ? claims.value
    : undefined;
}

/** Whether a pass is for this environment: any commons, or this one by its id and key. */
export const isBetaPassFor = (
  claims: BetaPassClaims,
  environment: { readonly id: string; readonly keyThumbprint: string | undefined },
) =>
  claims.aud === BETA_PASS_COMMONS_AUDIENCE ||
  (claims.aud === `env:${environment.id}` &&
    environment.keyThumbprint !== undefined &&
    claims.env_key === environment.keyThumbprint);

/** An installed app's request, to be signed with `createProof` over `GET <issuer>/pass`. */
export const encodeBetaPassRequest = (input: {
  readonly nonce: string;
  readonly device: string;
  readonly nowEpochSeconds: number;
}) =>
  Base64Url.encode(
    encodeNativeRequest({
      callback: BETA_PASS_NATIVE_CALLBACK,
      nonce: input.nonce,
      device: input.device,
      iat: input.nowEpochSeconds,
      exp: input.nowEpochSeconds + REQUEST_LIFETIME_SECONDS,
    }),
  );

/** Checks an installed app's request, and names the key that signed it. */
export function verifyBetaPassRequest(input: {
  readonly issuer: string;
  readonly request: string;
  readonly proof: string;
  readonly nowEpochSeconds: number;
}) {
  const request = decodeNativeRequest(input.request);
  if (
    Option.isNone(request) ||
    request.value.iat > input.nowEpochSeconds + CLOCK_SKEW_SECONDS ||
    request.value.exp <= input.nowEpochSeconds ||
    request.value.exp > request.value.iat + REQUEST_LIFETIME_SECONDS
  )
    return undefined;
  const proof = verifyDpopProof({
    proof: input.proof,
    method: "GET",
    url: `${input.issuer}/pass`,
    nowEpochSeconds: input.nowEpochSeconds,
    expectedAccessToken: input.request,
  });
  return proof.ok ? { ...request.value, jkt: proof.thumbprint } : undefined;
}
