import { NormalizedEmail } from "@t3tools/contracts/multiplayer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Jwk from "effect/jose/Jwk";
import * as Jwt from "effect/jose/Jwt";
import * as Schema from "effect/Schema";
import type { EnrollmentBinding } from "./memberIdentity.ts";
import { readRelayJwtKeyId, relayKeyId } from "./relayJwt.ts";

export const EMAIL_ATTESTATION_TYP = "t3-email-attestation-v2+jwt";
export const EMAIL_ATTESTATION_REQUEST_TYP = "t3-email-attest-request+jwt";
/** Where a commons asks its sign-in service whether an address it confirmed is still on the list. */
export const EMAIL_CHECK_PATH = "/check";
export const EmailCheckRequest = Schema.Struct({ token: Schema.String });
/** Says it either way with status 200, so nothing between the two is taken for a refusal. */
export const EmailCheckAnswer = Schema.Struct({ listed: Schema.Boolean });
/** The answer to a token this service did not make. */
export const EmailCheckInvalid = Schema.Struct({ error: Schema.Literal("invalid_token") });

const claims = Schema.Struct({
  iss: Schema.String,
  sub: Schema.Trimmed.check(Schema.isNonEmpty()),
  email: NormalizedEmail,
  aud: Schema.String,
  env_key: Schema.Trimmed.check(Schema.isNonEmpty()),
  nonce: Schema.String,
  cnf: Schema.Struct({ jkt: Schema.String }),
  /** Asks about this address later. Missing from a service that cannot answer. */
  check: Schema.optionalKey(Schema.String),
  iat: Schema.Int,
  exp: Schema.Int,
});

export class InvalidEmailAttestation extends Schema.TaggedError<InvalidEmailAttestation>()(
  "InvalidEmailAttestation",
  {},
) {}

export const importAttester = Effect.fn("EmailAttestation.import")(function* (
  issuer: string,
  pem: string,
) {
  const spki = pem.replace(/\\n/gu, "\n").trim();
  const key = yield* Jwk.importSpki(spki, "ML-DSA-65").pipe(
    Effect.catch(() => Jwk.importSpki(spki, "ML-DSA-87")),
  );
  return { issuer, key, kid: yield* relayKeyId(key) };
});

export const verifyEmailAttestation = Effect.fn("EmailAttestation.verify")(function* (
  pinned: Effect.Success<ReturnType<typeof importAttester>>,
  token: string,
  binding: EnrollmentBinding & { readonly envKey: string },
) {
  if ((yield* readRelayJwtKeyId(token)) !== pinned.kid) return yield* new InvalidEmailAttestation();
  const audience = "env:" + binding.environmentId;
  const verified = yield* Jwt.verify(claims, token, pinned.key, {
    typ: EMAIL_ATTESTATION_TYP,
    issuer: pinned.issuer,
    audience,
    maxTokenAge: "60 seconds",
    clockTolerance: "15 seconds",
  });
  const value = verified.claims;
  const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  if (
    value.aud !== audience ||
    value.env_key !== binding.envKey ||
    value.iat > now + 15 ||
    value.exp <= now ||
    value.exp > value.iat + 60 ||
    value.nonce !== binding.nonce ||
    value.cnf.jkt !== binding.dpopJkt
  )
    return yield* new InvalidEmailAttestation();
  return value;
});
