import { emailOrigins } from "./emailOrigins.ts";
import { AuthStandardClientScopes, AuthThreadWatchScope } from "@t3tools/contracts/auth";
import {
  OWNER_MEMBER_ID,
  type MemberChallenge,
  type MemberConfirmRequest,
  type MemberId,
  type MemberEnrollRequest,
  type MemberEnrollResponse,
} from "@t3tools/contracts/multiplayer";
import {
  EMAIL_ATTESTATION_REQUEST_TYP,
  verifyEmailAttestation,
} from "@t3tools/shared/emailAttestation";
import { hostKeyThumbprint } from "@t3tools/shared/hostRequest";
import { isThreadInviteToken } from "@t3tools/shared/remote";
import { isAppSignInCallback } from "@t3tools/shared/signInCallback";
import { verifyMemberChallenge } from "@t3tools/shared/memberIdentity";
import { readRelayJwtKeyId } from "@t3tools/shared/relayJwt";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Signature from "effect/crypto/Signature";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EmailChecks from "./EmailChecks.ts";
import { AdmissionDenied, admit, isAdmissionDenied, reserveNonce } from "./grants.ts";
import { MEMBER_SCOPES } from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { emailAttestersOf, signInServiceName } from "./signInService.ts";
import { admitInvited, anyoneInvited, isInvited } from "./threadInvites.ts";

const ChallengeClaims = Schema.fromJsonString(
  Schema.Struct({ environmentId: Schema.String, nonce: Schema.String, exp: Schema.Int }),
);
const encodeChallenge = Schema.encodeEffect(ChallengeClaims);
const decodeChallenge = Schema.decodeEffect(ChallengeClaims);
type Proof = {
  thumbprint: string;
  consume: Effect.Effect<
    void,
    EnvironmentAuth.ServerAuthInvalidCredentialError | EnvironmentAuth.ServerAuthInternalError
  >;
};
export interface MemberChallengeInput {
  readonly origin?: string | undefined;
  readonly callback?: string | undefined;
  readonly device?: string | undefined;
  readonly dpopJkt?: string | undefined;
}

export const pemToBase64UrlSpki = (pem: string): string | undefined => {
  const body = pem
    .replace(/\\n/gu, "\n")
    .replace(/-----(BEGIN|END) PUBLIC KEY-----/gu, "")
    .replace(/\s+/gu, "");
  if (body.length === 0) return undefined;
  const der = Base64.decode(body);
  return Result.isSuccess(der) ? Base64Url.encode(der.success) : undefined;
};

// Any app, or the /pair page of any site. This only checks the shape: the Worker refuses a site that is
// not this commons's own and any app but Z3, unless its CALLBACKS lists them.
const isSafeAttesterCallback = (callback: string): boolean => {
  if (isAppSignInCallback(callback)) return true;
  const parsed = URL.parse(callback);
  return parsed?.protocol === "https:" && callback === `${parsed.origin}/pair`;
};

export class Enrollment extends Context.Service<
  Enrollment,
  {
    readonly challenge: (
      input?: MemberChallengeInput,
    ) => Effect.Effect<MemberChallenge, AdmissionDenied>;
    readonly enroll: (
      body: MemberEnrollRequest,
      proof: Proof | undefined,
    ) => Effect.Effect<MemberEnrollResponse, AdmissionDenied>;
    /** For someone whose session signed the request in. `jkt` is the key it proved. */
    readonly confirm: (
      body: MemberConfirmRequest,
      id: MemberId,
      jkt: string,
    ) => Effect.Effect<void, AdmissionDenied>;
  }
>()("t3/multiplayer/Enrollment") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const signature = yield* Signature.Signature;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const store = yield* MultiplayerStore.MultiplayerStore;
  const checks = yield* EmailChecks.EmailChecks;
  const signingKey = yield* Effect.serviceOption(EnvironmentSigningKey);
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const envKey = Option.isSome(signingKey)
    ? (hostKeyThumbprint(signingKey.value.publicKey) ?? undefined)
    : undefined;
  const envKeySpki = Option.isSome(signingKey)
    ? pemToBase64UrlSpki(signingKey.value.publicKey)
    : undefined;
  // Per-process: a challenge never initializes a persistent signing key.
  const signer = yield* PayloadSigner.fromSecret(crypto.getRandomValues(new Uint8Array(32)));
  const attesters = yield* emailAttestersOf(store);
  const attesterName = yield* signInServiceName;
  // All of them have the same one.
  const issuer = attesters[0]?.issuer;
  const { origins, isMissing } = yield* emailOrigins;
  if (issuer !== undefined && isMissing)
    yield* Effect.logWarning(
      "Nobody can be invited to this commons by email, as it does not know the address people open. Start it with --public-url https://commons.example.com, or set T3CODE_PUBLIC_URL, using your own address, or none if it has none.",
    );
  const challenge = Effect.fn("Enrollment.challenge")(function* (
    input?: MemberChallengeInput,
  ): Effect.fn.Return<MemberChallenge, AdmissionDenied> {
    // Someone can be invited to a single thread of a personal environment, by email only.
    if (!store.isShared() && !(yield* anyoneInvited(sql).pipe(Effect.orDie)))
      return yield* new AdmissionDenied();
    const nowMs = yield* Clock.currentTimeMillis;
    const nonce = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
    const payload = yield* encodeChallenge({
      environmentId,
      nonce,
      exp: nowMs + 300000,
    }).pipe(Effect.orDie);
    if (store.ownSignIn() !== undefined) {
      return {
        environmentId,
        nonce,
        challengeToken: payload + "." + (yield* signer.sign(payload)),
        methods: [],
        keyAlgorithms: [],
        ownSignIn: true,
      };
    }
    let attesterRequest: string | undefined;
    if (
      issuer !== undefined &&
      Option.isSome(signingKey) &&
      envKeySpki !== undefined &&
      input?.origin !== undefined &&
      input.callback !== undefined &&
      input.dpopJkt !== undefined &&
      input.device !== undefined
    ) {
      const canonicalOrigin = input.origin;
      if (
        origins.has(canonicalOrigin) &&
        isSafeAttesterCallback(input.callback) &&
        /^[\w-]{43}$/u.test(input.dpopJkt) &&
        /^[\p{L}\p{N} ._()-]{1,64}$/u.test(input.device)
      ) {
        const iat = Math.floor(nowMs / 1000);
        attesterRequest = yield* signingKey.value
          .sign({
            typ: EMAIL_ATTESTATION_REQUEST_TYP,
            payload: {
              aud: issuer,
              envId: environmentId,
              envKey: envKeySpki,
              origin: canonicalOrigin,
              callback: input.callback,
              nonce,
              jkt: input.dpopJkt,
              device: input.device,
              iat,
              exp: iat + 300,
            },
          })
          .pipe(Effect.orElseSucceed(() => undefined));
      }
    }
    return {
      environmentId,
      nonce,
      challengeToken: payload + "." + (yield* signer.sign(payload)),
      methods: [
        ...(store.isShared() ? (["key"] as const) : []),
        ...(attesterRequest ? (["email"] as const) : []),
      ],
      keyAlgorithms: ["mldsa65", "mldsa87", "es384"],
      ...(issuer === undefined
        ? {}
        : { attesterUrl: issuer + "/attest", ...(attesterName ? { attesterName } : {}) }),
      ...(attesterRequest !== undefined ? { attesterRequest } : {}),
    };
  });
  const readChallenge = Effect.fnUntraced(function* (token: string) {
    const index = token.lastIndexOf(".");
    const payload = token.slice(0, index);
    if (index < 1 || !(yield* signer.verify(payload, token.slice(index + 1))))
      return yield* new AdmissionDenied();
    const claims = yield* decodeChallenge(payload);
    if (claims.environmentId !== environmentId || claims.exp <= (yield* Clock.currentTimeMillis))
      return yield* new AdmissionDenied();
    return claims;
  });
  const readEmail = Effect.fnUntraced(function* (
    emailJwt: string,
    binding: { environmentId: string; nonce: string; dpopJkt: string },
  ) {
    const kid = yield* readRelayJwtKeyId(emailJwt);
    const pin = attesters.find((attester) => attester.kid === kid);
    if (!pin || !envKey) return yield* new AdmissionDenied();
    return yield* verifyEmailAttestation(pin, emailJwt, { ...binding, envKey }).pipe(
      Effect.provideService(Signature.Signature, signature),
    );
  });
  const enroll = Effect.fn("Enrollment.enroll")(
    function* (body: MemberEnrollRequest, proof: Proof | undefined) {
      if (store.ownSignIn() !== undefined) return yield* new AdmissionDenied();
      const invitation =
        body.inviteToken !== undefined && isThreadInviteToken(body.inviteToken)
          ? body.inviteToken
          : undefined;
      if (invitation !== undefined && !proof) return yield* new AdmissionDenied();
      if (
        (invitation === undefined && !store.isShared()) ||
        (!proof && (!body.inviteToken || body.emailJwt || body.keyProof))
      )
        return yield* new AdmissionDenied();
      const claims = yield* readChallenge(body.challengeToken);
      const binding = { environmentId, nonce: claims.nonce, dpopJkt: proof?.thumbprint ?? "" };
      const keyProof = body.keyProof;
      const key = keyProof
        ? yield* Effect.tryPromise({
            try: () => verifyMemberChallenge(keyProof, binding),
            catch: () => new AdmissionDenied(),
          })
        : undefined;
      const identity = body.emailJwt ? yield* readEmail(body.emailJwt, binding) : undefined;
      if (invitation !== undefined && proof) {
        const person = yield* sql.withTransaction(
          Effect.gen(function* () {
            const admitted = yield* admitInvited(sql, { ...claims, token: invitation, identity });
            yield* proof.consume;
            return admitted;
          }),
        );
        const issued = yield* auth.createPairingLink({
          subject: person.id,
          scopes: [AuthThreadWatchScope],
          ttl: Duration.minutes(2),
          label: person.name,
          proofKeyThumbprint: proof.thumbprint,
        });
        // Removed since: the end of their pairing links did not see this one.
        if (!(yield* isInvited(sql, person.id))) {
          yield* auth.revokePairingLink(issued.id);
          return yield* new AdmissionDenied();
        }
        yield* store.accessChanged;
        return {
          pairingCredential: issued.credential,
          memberId: person.id,
          memberName: person.name,
          threadId: person.threadId,
        };
      }
      const grant = yield* sql.withTransaction(
        Effect.gen(function* () {
          const result = yield* admit(sql, { ...claims, token: body.inviteToken, key, identity });
          if (proof) yield* proof.consume;
          return result;
        }),
      );
      const { memberId, memberName } = grant;
      const issued = yield* auth.createPairingLink({
        subject: MultiplayerStore.memberSubject(memberId),
        scopes: memberId === OWNER_MEMBER_ID ? AuthStandardClientScopes : MEMBER_SCOPES,
        ttl: Duration.minutes(2),
        label: memberName,
        ...(proof ? { proofKeyThumbprint: proof.thumbprint } : {}),
      });
      yield* sql`DELETE FROM shared_grant_pairings WHERE expires_at<=${DateTime.formatIso(yield* DateTime.now)}`;
      const bound =
        yield* sql`INSERT INTO shared_grant_pairings(pairing_id,grant_id,key_id,expires_at)
        SELECT ${issued.id},grant_id,${key ?? null},${DateTime.formatIso(issued.expiresAt)}
        FROM shared_grants WHERE grant_id=${grant.grantId} AND state='active' AND revoked_at IS NULL AND
          (${key ?? null} IS NULL OR EXISTS(SELECT 1 FROM shared_grant_keys WHERE grant_id=${grant.grantId} AND key_id=${key ?? null} AND revoked_at IS NULL))
        RETURNING pairing_id`;
      if (!bound.length) {
        yield* auth.revokePairingLink(issued.id);
        return yield* new AdmissionDenied();
      }
      return { pairingCredential: issued.credential, memberId, memberName };
    },
    Effect.mapError((cause) => (isAdmissionDenied(cause) ? cause : new AdmissionDenied())),
  );
  const confirm = Effect.fn("Enrollment.confirm")(
    function* (body: MemberConfirmRequest, id: MemberId, jkt: string) {
      const claims = yield* readChallenge(body.challengeToken);
      const binding = { environmentId, nonce: claims.nonce, dpopJkt: jkt };
      const identity = yield* readEmail(body.emailJwt, binding);
      yield* sql.withTransaction(reserveNonce(sql, claims));
      yield* checks.confirm(id, identity);
    },
    Effect.mapError((cause) => (isAdmissionDenied(cause) ? cause : new AdmissionDenied())),
  );
  return Enrollment.of({ challenge, enroll, confirm });
});

export const layer = Layer.effect(Enrollment, make);
