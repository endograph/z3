/**
 * Signing in to a commons at the OpenID Connect service its owner chose. `layer` also closes such a
 * commons: it refuses every session and pairing code that `signInRecords` does not list.
 */
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  COMMONS_SIGN_IN_PATH,
  MEMBER_SIGN_IN_FINISH_PATH,
  MEMBER_SIGN_IN_START_PATH,
  type MemberEnrollResponse,
  type MemberSignInFinishRequest,
  MemberSignInFinishRequest as FinishRequest,
  type MemberSignInRefusal,
  type MemberSignInStart,
  MemberSignInStartRequest,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import { isAppSignInCallback } from "@t3tools/shared/signInCallback";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { checkRequestDpopProof } from "../auth/dpop.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { makeAuthorizer, SignInRefused } from "./Authorizer.ts";
import { admitAccount, bindActiveGrantPairing, reserveNonce } from "./grants.ts";
import { MEMBER_SCOPES } from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import {
  admitPairing,
  clientSecretName,
  isCodeAdmitted,
  isSessionAdmitted,
  lastSignInEnd,
  type OwnSignIn,
} from "./signInRecords.ts";

const ATTEMPT_TTL_MS = 5 * 60_000;
/** How many sign-ins may ask the service about a code at once, and how long others wait for that. */
const MAX_REDEEMING = 8;
const REDEEM_WAIT = Duration.seconds(5);
const MAX_ATTEMPTED = 10_000;
const PAIRING_TTL = Duration.minutes(2);
/** Dates are compared as text, which holds until years have five digits. */
const LATEST_END = Date.UTC(9999, 0, 1);

const Attempt = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    /** The thumbprint of the key that started it, which alone can finish it. */
    jkt: Schema.String,
    callback: Schema.String,
    exp: Schema.Int,
  }),
);
const encodeAttempt = Schema.encodeEffect(Attempt);
const decodeAttempt = Schema.decodeUnknownOption(Attempt);

/** What a service may answer instead of a code. Anything else reaches the app as `server_error`. */
const KNOWN_ERRORS: ReadonlySet<string> = new Set([
  "access_denied",
  "account_selection_required",
  "consent_required",
  "interaction_required",
  "invalid_request",
  "invalid_scope",
  "login_required",
  "server_error",
  "temporarily_unavailable",
  "unauthorized_client",
  "unsupported_response_type",
]);

interface Proof {
  readonly thumbprint: string;
  readonly consume: Effect.Effect<
    void,
    EnvironmentAuth.ServerAuthInvalidCredentialError | EnvironmentAuth.ServerAuthInternalError
  >;
}

interface Flow {
  readonly start: (input: {
    readonly callback: string;
    readonly thumbprint: string;
  }) => Effect.Effect<MemberSignInStart, SignInRefused>;
  /** Where the browser goes on from `/sign-in`. Undefined unless this server signed the state. */
  readonly returnTo: (query: URLSearchParams) => Effect.Effect<string | undefined>;
  readonly finish: (
    body: MemberSignInFinishRequest,
    proof: Proof,
  ) => Effect.Effect<MemberEnrollResponse, SignInRefused>;
}

export class CommonsSignIn extends Context.Service<
  CommonsSignIn,
  {
    /** Undefined where Z3 signs people in itself. */
    readonly flow: Flow | undefined;
  }
>()("t3/multiplayer/CommonsSignIn") {}

const makeFlow = Effect.fnUntraced(function* (signIn: OwnSignIn) {
  const store = yield* MultiplayerStore.MultiplayerStore;
  const sql = yield* SqlClient.SqlClient;
  const pairings = yield* PairingGrantStore.PairingGrantStore;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const secret = Option.map(yield* secrets.get(clientSecretName(signIn)), (bytes) =>
    new TextDecoder().decode(bytes),
  );
  const authorizer = yield* makeAuthorizer(signIn, Option.getOrUndefined(secret));
  // Both live as long as this process, so a restart only means starting a sign-in again.
  const signer = yield* PayloadSigner.fromSecret(crypto.getRandomValues(new Uint8Array(32)));
  const derive = yield* PayloadSigner.fromSecret(crypto.getRandomValues(new Uint8Array(32)));
  // `startShared` lets nobody start such a commons without exactly one.
  const origin = store.publicOrigins()?.[0] ?? "";
  const redirectUri = origin + COMMONS_SIGN_IN_PATH;
  // The service sees the nonce, so it must say nothing about the verifier.
  const verifierOf = (id: string) => derive.sign(`verifier:${id}`);
  const nonceOf = (id: string) => derive.sign(`nonce:${id}`);

  const redeeming = yield* Semaphore.make(MAX_REDEEMING);
  /**
   * The attempts that brought a code, with their ends. In memory, as a stranger's leaves nothing on
   * disk. Past the limit it forgets the oldest: that one could ask again, but never sign in twice.
   */
  const attempted = new Map<string, number>();
  /** Whether this is the first code of an attempt. */
  const claim = (id: string, exp: number, now: number) => {
    if (attempted.has(id)) return false;
    for (const [other, end] of attempted) {
      if (end > now && attempted.size < MAX_ATTEMPTED) break;
      attempted.delete(other);
    }
    attempted.set(id, exp);
    return true;
  };

  /** An attempt this server signed, too old ones included. */
  const readState = Effect.fnUntraced(function* (state: string) {
    const [payload, signature, extra] = state.split(".");
    if (!payload || !signature || extra !== undefined) return undefined;
    if (!(yield* signer.verify(payload, signature))) return undefined;
    const text = Option.getOrUndefined(Result.getSuccess(Base64Url.decodeString(payload)));
    return Option.getOrUndefined(decodeAttempt(text));
  });

  const start: Flow["start"] = Effect.fn("CommonsSignIn.start")(function* (input) {
    if (!ManagedLimits.allowsRemoteClients(policy)) {
      return yield* new SignInRefused({
        reason: "unavailable",
        detail: "This server's policy lets no other device in.",
      });
    }
    // Whoever sent someone the link that this makes would get the code at any other address.
    if (!isAppSignInCallback(input.callback) && input.callback !== `${origin}/pair`) {
      return yield* new SignInRefused({ reason: "wrong_address" });
    }
    const id = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
    const payload = Base64Url.encode(
      yield* encodeAttempt({
        id,
        jkt: input.thumbprint,
        callback: input.callback,
        exp: (yield* Clock.currentTimeMillis) + ATTEMPT_TTL_MS,
      }).pipe(Effect.orDie),
    );
    const state = `${payload}.${yield* signer.sign(payload)}`;
    const challenge = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(yield* verifierOf(id)))
      .pipe(Effect.orDie);
    return {
      state,
      url: yield* authorizer.authorizationUrl({
        redirectUri,
        state,
        nonce: yield* nonceOf(id),
        challenge: Base64Url.encode(challenge),
      }),
    };
  });

  const returnTo: Flow["returnTo"] = Effect.fn("CommonsSignIn.returnTo")(function* (query) {
    const state = query.get("state") ?? "";
    const attempt = yield* readState(state);
    if (attempt === undefined || attempt.exp <= (yield* Clock.currentTimeMillis)) return undefined;
    const code = query.get("code");
    const error = query.get("error");
    const answer =
      error !== null
        ? { error: KNOWN_ERRORS.has(error) ? error : "server_error" }
        : code !== null && code !== ""
          ? { code }
          : { error: "server_error" };
    // Another commons can pass this sign-in on to its own people. The key tells their app that.
    const fragment = new URLSearchParams({ ...answer, state, key: attempt.jkt }).toString();
    return `${attempt.callback}#${fragment}`;
  });

  const finish: Flow["finish"] = Effect.fn("CommonsSignIn.finish")(function* (body, proof) {
    const attempt = yield* readState(body.state);
    if (attempt === undefined || attempt.jkt !== proof.thumbprint) {
      return yield* new SignInRefused({ reason: "invalid" });
    }
    if (attempt.exp <= (yield* Clock.currentTimeMillis) || attempted.has(attempt.id)) {
      return yield* new SignInRefused({ reason: "expired" });
    }
    const account = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* redeeming.takeScoped(1).pipe(
          Effect.timeout(REDEEM_WAIT),
          Effect.catchTags({
            TimeoutError: () =>
              Effect.fail(
                new SignInRefused({ reason: "unavailable", detail: "Too many sign-ins at once." }),
              ),
          }),
        );
        // Only now, so that whoever found no room can still try again.
        const asked = yield* Clock.currentTimeMillis;
        if (attempt.exp <= asked || !claim(attempt.id, attempt.exp, asked)) {
          return yield* new SignInRefused({ reason: "expired" });
        }
        return yield* authorizer.redeem({
          code: body.code,
          redirectUri,
          verifier: yield* verifierOf(attempt.id),
          nonce: yield* nonceOf(attempt.id),
        });
      }),
    );
    const { email } = account;
    const now = yield* Clock.currentTimeMillis;
    const signInEnd =
      signIn.lasts === "token" ? account.tokenEndsAt : now + Duration.toMillis(signIn.lasts);
    if (signInEnd <= now) {
      return yield* new SignInRefused({
        reason: "expired",
        detail: "The ID token had already ended, and with --sign-in-lasts token so does a sign-in.",
      });
    }
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* reserveNonce(sql, { nonce: `sign-in:${attempt.id}`, exp: attempt.exp }).pipe(
            Effect.catchTags({
              AdmissionDenied: () => Effect.fail(new SignInRefused({ reason: "expired" })),
            }),
          );
          const person = yield* admitAccount(sql, {
            issuer: account.issuer,
            subject: account.subject,
            email: "verified" in email ? email.verified : undefined,
          });
          if (person === undefined) {
            return yield* "problem" in email
              ? new SignInRefused({ reason: email.problem, detail: EMAIL_PROBLEM[email.problem] })
              : new SignInRefused({ reason: "not_invited" });
          }
          // Not before, since it writes a file and anyone can start a sign-in.
          yield* proof.consume.pipe(
            // oxlint-disable-next-line t3code/require-error-cause -- A replayed proof has nothing to explain.
            Effect.mapError(() => new SignInRefused({ reason: "invalid" })),
          );
          const subject = MultiplayerStore.memberSubject(person.memberId);
          // Not `EnvironmentAuth.createPairingLink`: it waits for a lock that a waiting device holds
          // while it needs the database, which this transaction holds.
          const issued = yield* pairings.issueOneTimeToken({
            subject,
            scopes: person.memberId === OWNER_MEMBER_ID ? AuthStandardClientScopes : MEMBER_SCOPES,
            ttl: PAIRING_TTL,
            label: person.memberName,
            proofKeyThumbprint: proof.thumbprint,
          });
          yield* bindActiveGrantPairing(
            sql,
            person.memberId,
            issued.id,
            DateTime.formatIso(issued.expiresAt),
          );
          yield* admitPairing(sql, issued.id, {
            kind: "person",
            endsAt: Math.min(signInEnd, person.endsAt, LATEST_END),
          });
          return {
            pairingCredential: issued.credential,
            memberId: person.memberId,
            memberName: person.memberName,
          };
        }),
      )
      .pipe(
        Effect.catchIf(
          (error) => error._tag !== "SignInRefused",
          (cause) =>
            Effect.andThen(
              Effect.logError("A sign-in could not be recorded.", { cause }),
              new SignInRefused({ reason: "invalid" }),
            ),
        ),
      );
  });

  return { start, returnTo, finish } satisfies Flow;
});

const EMAIL_PROBLEM = {
  email_missing:
    "The ID token of someone new has no email that anyone can be invited with, so nobody can tell who was invited. Let the sign-in service put it in the ID token, for the scope email.",
  email_unverified:
    "The ID token of someone new does not say email_verified: true, so its email proves nothing. Mark the address as verified at the sign-in service.",
} as const;

const refusal = (diagnostic: string) =>
  new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic });
/** The settings of a commons say no here as an organization's do, with a reason in words. */
const refuseCodes = (action: string) =>
  new ManagedLimits.ManagedPolicyRefusedError({
    organization: "This commons",
    action,
    detail: "as each device signs in for itself",
  });

const internal = (cause: unknown) =>
  new EnvironmentAuth.ServerAuthSessionCredentialValidationError({ cause });

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const sql = yield* SqlClient.SqlClient;
    const signIn = store.ownSignIn();
    if (signIn === undefined) {
      return Context.make(CommonsSignIn, { flow: undefined }).pipe(
        Context.add(EnvironmentAuth.EnvironmentAuth, auth),
        Context.add(SessionStore.SessionStore, sessions),
      );
    }

    const isListed = (sessionId: string) =>
      isSessionAdmitted(sql, sessionId).pipe(Effect.mapError(internal));
    const check = Effect.fnUntraced(function* (sessionId: string) {
      if (!(yield* isListed(sessionId))) {
        return yield* refusal("The session was not made by signing in to this commons.");
      }
    });
    const checkCode = Effect.fnUntraced(function* (credential: string) {
      const code = PairingGrantStore.storedCredential(credential);
      if (!(yield* isCodeAdmitted(sql, code).pipe(Effect.mapError(internal)))) {
        return yield* refusal("The code was not made by signing in to this commons.");
      }
    });

    /** Completes when nobody keeps this link's person signed in. For anything else, never. */
    const awaitLapse = Effect.fnUntraced(function* (sessionId: AuthSessionId) {
      const link = store.linkSession(sessionId);
      if (link === undefined) return yield* Effect.never;
      const changes = yield* sessions.subscribeChanges;
      while (true) {
        const end = yield* lastSignInEnd(sql, link.memberId).pipe(
          Effect.mapError(
            (cause) => new SessionStore.SessionCredentialVerificationError({ sessionId, cause }),
          ),
        );
        const remaining = end - (yield* Clock.currentTimeMillis);
        if (remaining <= 0) return;
        yield* PubSub.take(changes).pipe(Effect.timeoutOption(Duration.millis(remaining)));
      }
    }, Effect.scoped);

    const closedAuth = EnvironmentAuth.EnvironmentAuth.of({
      ...auth,
      getSessionState: Effect.fn("CommonsSignIn.getSessionState")(function* (request) {
        const state = yield* auth.getSessionState(request);
        return state.sessionId === undefined || (yield* isListed(state.sessionId))
          ? state
          : { authenticated: false, auth: state.auth };
      }),
      createBrowserSession: Effect.fn("CommonsSignIn.createBrowserSession")(function* (
        credential,
        ...input
      ) {
        yield* checkCode(credential);
        return yield* auth.createBrowserSession(credential, ...input);
      }),
      exchangeBootstrapCredentialForAccessToken: Effect.fn("CommonsSignIn.exchangeCredential")(
        function* (credential, ...input) {
          yield* checkCode(credential);
          return yield* auth.exchangeBootstrapCredentialForAccessToken(credential, ...input);
        },
      ),
      renewAccessToken: Effect.fn("CommonsSignIn.renewAccessToken")(
        function* (token, thumbprint, consumeProof, beforeRenewal) {
          return yield* auth.renewAccessToken(token, thumbprint, consumeProof, (sessionId) =>
            Effect.andThen(check(sessionId), beforeRenewal?.(sessionId) ?? Effect.void),
          );
        },
      ),
      authenticateHttpRequest: Effect.fn("CommonsSignIn.authenticateHttpRequest")(
        function* (request) {
          const session = yield* auth.authenticateHttpRequest(request);
          yield* check(session.sessionId);
          return session;
        },
      ),
      authenticateWebSocketUpgrade: Effect.fn("CommonsSignIn.authenticateWebSocketUpgrade")(
        function* (...input) {
          const session = yield* auth.authenticateWebSocketUpgrade(...input);
          yield* check(session.sessionId);
          return session;
        },
      ),
      authenticateMcpClient: Effect.fn("CommonsSignIn.authenticateMcpClient")(
        function* (request, options, beforeRenewal) {
          return yield* auth.authenticateMcpClient(
            request,
            options,
            Effect.fnUntraced(function* (sessionId) {
              // These two lists are written when a person links a computer and the owner lets an app in.
              if (
                store.linkSession(sessionId) === undefined &&
                store.appSession(sessionId) === undefined
              ) {
                return yield* refusal("The session belongs to no link or app of this commons.");
              }
              if (beforeRenewal) yield* beforeRenewal(sessionId);
            }),
          );
        },
      ),
      issuePairingCredential: ((
        ...input: Parameters<typeof auth.issuePairingCredential>
      ): ReturnType<typeof auth.issuePairingCredential> =>
        // Linking a computer takes one of these, which only the link's own sign-in can spend.
        input[0]?.purpose === "peer-link"
          ? auth.issuePairingCredential(...input)
          : Effect.fail(refuseCodes("pairing codes"))) as typeof auth.issuePairingCredential,
      issueConnectCredential: Effect.fn("CommonsSignIn.issueConnectCredential")(function* () {
        return yield* refuseCodes("T3 Connect");
      }),
    });

    return Context.make(CommonsSignIn, { flow: yield* makeFlow(signIn) }).pipe(
      Context.add(EnvironmentAuth.EnvironmentAuth, closedAuth),
      Context.add(
        SessionStore.SessionStore,
        SessionStore.SessionStore.of({
          ...sessions,
          awaitInvalidation: Effect.fn("CommonsSignIn.awaitInvalidation")(
            function* (sessionId, proofKeyThumbprint) {
              yield* Effect.raceFirst(
                sessions.awaitInvalidation(sessionId, proofKeyThumbprint),
                awaitLapse(sessionId),
              );
            },
          ),
        }),
      ),
    );
  }),
);

const noStore = { "cache-control": "no-store" };
/** The query holds the code, which no page after this one may learn. */
const private_ = { ...noStore, "referrer-policy": "no-referrer" };

const PROBLEM_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Sign-in not finished</title>
</head>
<body style="font-family: system-ui, sans-serif; margin: 15vh auto; max-width: 28rem; padding: 0 1.5rem">
<h1 style="font-size: 1.25rem">This sign-in cannot be finished</h1>
<p>It took too long, or it was not started here. Go back to where you started and sign in again.</p>
</body>
</html>
`;

const respond = <A, R>(
  effect: Effect.Effect<
    A,
    | SignInRefused
    | EnvironmentAuth.ServerAuthInvalidCredentialError
    | EnvironmentAuth.ServerAuthInternalError,
    R
  >,
) =>
  effect.pipe(
    Effect.map((value) => HttpServerResponse.jsonUnsafe(value, { headers: noStore })),
    Effect.catch((error) =>
      Effect.gen(function* () {
        const { reason, detail } =
          error._tag === "SignInRefused"
            ? error
            : { reason: "invalid" as const, detail: undefined };
        // Never who it was: the service's own log says that.
        yield* Effect.logWarning(
          "A sign-in to this commons was refused.",
          detail === undefined ? { reason } : { reason, detail },
        );
        return HttpServerResponse.jsonUnsafe({ reason } satisfies MemberSignInRefusal, {
          status: 403,
          headers: noStore,
        });
      }),
    ),
  );

const readBody = Effect.fn("CommonsSignIn.readBody")(function* <S extends Schema.Constraint>(
  schema: S,
  limit: number,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    // oxlint-disable-next-line t3code/require-error-cause -- It quotes the body, and spans keep it.
    Effect.mapError(() => new SignInRefused({ reason: "invalid" })),
  );
});

const routesOf = (flow: Flow) =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      COMMONS_SIGN_IN_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const [, query = ""] = request.url.split("?", 2);
        const target = yield* flow.returnTo(new URLSearchParams(query));
        return target === undefined
          ? HttpServerResponse.text(PROBLEM_PAGE, {
              status: 400,
              contentType: "text/html; charset=utf-8",
              headers: {
                ...private_,
                "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
              },
            })
          : HttpServerResponse.redirect(target, { headers: private_ });
      }).pipe(HttpMiddleware.withLoggerDisabled),
    ),
    HttpRouter.add(
      "POST",
      MEMBER_SIGN_IN_START_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { callback } = yield* readBody(MemberSignInStartRequest, 1024);
        const { thumbprint } = yield* checkRequestDpopProof({ request });
        return yield* flow.start({ callback, thumbprint });
      }).pipe(respond),
    ),
    HttpRouter.add(
      "POST",
      MEMBER_SIGN_IN_FINISH_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = yield* readBody(FinishRequest, 16 * 1024);
        return yield* flow.finish(body, yield* checkRequestDpopProof({ request }));
      }).pipe(respond),
    ),
  );

/** Only where they lead somewhere: elsewhere the web app answers at these paths, as it always has. */
export const layerRoutes = Layer.unwrap(
  Effect.map(CommonsSignIn, ({ flow }) => (flow === undefined ? Layer.empty : routesOf(flow))),
);
