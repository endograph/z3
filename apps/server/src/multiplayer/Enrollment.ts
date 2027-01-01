/** Joining with a one-time link, a key or both. Whoever needs an email uses `CommonsSignIn`. */
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import {
  type MemberChallenge,
  type MemberEnrollRequest,
  type MemberEnrollResponse,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import { isPrivateNetworkHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import { verifyMemberChallenge } from "@t3tools/shared/memberIdentity";
import { isThreadInviteToken } from "@t3tools/shared/remote";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { CommonsSignIn } from "./CommonsSignIn.ts";
import {
  AdmissionDenied,
  admit,
  bindActiveGrantPairing,
  isAdmissionDenied,
  MEMBER_SCOPES,
  reserveNonce,
} from "./grants.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { anyoneInvited } from "./threadInvites.ts";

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
export class Enrollment extends Context.Service<
  Enrollment,
  {
    readonly challenge: () => Effect.Effect<MemberChallenge, AdmissionDenied>;
    readonly enroll: (
      body: MemberEnrollRequest,
      proof: Proof | undefined,
      /** What the client opened. Its proof is for this address. */
      address: URL | undefined,
    ) => Effect.Effect<MemberEnrollResponse, AdmissionDenied>;
  }
>()("t3/multiplayer/Enrollment") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const store = yield* MultiplayerStore.MultiplayerStore;
  const { flow } = yield* CommonsSignIn;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  // Per-process: a challenge never initializes a persistent signing key.
  const signer = yield* PayloadSigner.fromSecret(crypto.getRandomValues(new Uint8Array(32)));
  const canJoin = store.isShared() && !store.isClosed();

  const challenge: Enrollment["Service"]["challenge"] = Effect.fn("Enrollment.challenge")(
    function* () {
      // Someone can be invited to a single thread of a personal environment, by email only.
      if (!store.isShared() && !(yield* anyoneInvited(sql).pipe(Effect.orDie)))
        return yield* new AdmissionDenied();
      const nonce = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
      const payload = yield* encodeChallenge({
        environmentId,
        nonce,
        exp: (yield* Clock.currentTimeMillis) + 300000,
      }).pipe(Effect.orDie);
      return {
        environmentId,
        nonce,
        challengeToken: payload + "." + (yield* signer.sign(payload)),
        methods: [
          ...(canJoin ? (["key"] as const) : []),
          ...(flow === undefined ? [] : (["email"] as const)),
        ],
        keyAlgorithms: ["mldsa65", "mldsa87", "es384"],
        ...(store.isClosed() ? { ownSignIn: true } : {}),
      };
    },
  );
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
  /**
   * Nobody records private addresses, and only someone on the same network can be behind one. But
   * Tailscale Funnel puts a tailnet's names on the internet, always over HTTPS.
   */
  const isHere = (address: URL | undefined) => {
    const origins = store.publicOrigins();
    return (
      address !== undefined &&
      (origins === undefined ||
        origins.includes(address.origin) ||
        (isPrivateNetworkHost(address.hostname) &&
          !(
            address.protocol === "https:" && normalizeHostname(address.hostname).endsWith(".ts.net")
          )))
    );
  };
  const enroll = Effect.fn("Enrollment.enroll")(
    function* (body: MemberEnrollRequest, proof: Proof | undefined, address: URL | undefined) {
      const { inviteToken: token, keyProof } = body;
      if (store.isClosed()) return yield* new AdmissionDenied();
      // Whom it is for shows only in an email.
      if (token !== undefined && isThreadInviteToken(token))
        return yield* new AdmissionDenied({ required: "email" });
      if (!canJoin || (!proof && (!token || keyProof))) return yield* new AdmissionDenied();
      // Another commons could pass on what a key signs there. A link says itself where it is for.
      if (!token && !isHere(address)) return yield* new AdmissionDenied();
      const claims = yield* readChallenge(body.challengeToken);
      const binding = { environmentId, nonce: claims.nonce, dpopJkt: proof?.thumbprint ?? "" };
      // Elsewhere a link counts alone. With a key that was passed on, it would take that key away from
      // the person it belongs to.
      const key =
        keyProof && isHere(address)
          ? yield* Effect.tryPromise({
              try: () => verifyMemberChallenge(keyProof, binding),
              catch: () => new AdmissionDenied(),
            })
          : undefined;
      const { memberId, memberName } = yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* reserveNonce(sql, claims);
          const person = yield* admit(sql, { token, key });
          if (proof) yield* proof.consume;
          return person;
        }),
      );
      const issued = yield* auth.createPairingLink({
        subject: MultiplayerStore.memberSubject(memberId),
        scopes: memberId === OWNER_MEMBER_ID ? AuthStandardClientScopes : MEMBER_SCOPES,
        ttl: Duration.minutes(2),
        label: memberName,
        ...(proof ? { proofKeyThumbprint: proof.thumbprint } : {}),
      });
      yield* bindActiveGrantPairing(
        sql,
        memberId,
        issued.id,
        DateTime.formatIso(issued.expiresAt),
        key,
      ).pipe(Effect.tapError(() => auth.revokePairingLink(issued.id).pipe(Effect.ignore)));
      return { pairingCredential: issued.credential, memberId, memberName };
    },
    Effect.mapError((cause) => (isAdmissionDenied(cause) ? cause : new AdmissionDenied())),
  );
  return Enrollment.of({ challenge, enroll });
});

export const layer = Layer.effect(Enrollment, make);
