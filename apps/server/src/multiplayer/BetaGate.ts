/**
 * The private beta: only people on an email list can use a commons. Temporary. To remove it, delete
 * this module and its table and follow the compile errors.
 *
 * `layer` puts one check in front of `EnvironmentAuth`, `SessionStore` and `AssetSigner`. Commands
 * on the host open the database without this layer, which is why they need no pass.
 */
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { MemberId } from "@t3tools/contracts/multiplayer";
import {
  BETA_PASS_HEADER,
  BETA_PASS_PATH,
  BETA_PASS_PROOF_HEADER,
  BETA_PASS_REQUEST_TYP,
  BETA_SIGN_IN_PATH,
  BetaSignInRequest,
  betaPassIssuer,
  isBetaPassFor,
  readBetaPass,
} from "@t3tools/shared/betaPass";
import { hostKeyThumbprint } from "@t3tools/shared/hostRequest";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as AssetSigner from "../assets/AssetSigner.ts";
import { checkRequestDpopProof } from "../auth/dpop.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "../auth/http.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { requestUrl } from "../requestUrl.ts";
import { emailOrigins } from "./emailOrigins.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { invitedId, isInvited, isInvitedId, isPersonSubject } from "./threadInvites.ts";

declare const __T3CODE_BUILD_BETA_PASS_ISSUER__: string | undefined;
declare const __T3CODE_BUILD_BETA_PASS_PUBLIC_KEYS__: string | undefined;

const buildValues = Config.all({
  issuer: Config.String("T3CODE_BETA_PASS_ISSUER").pipe(
    Config.withDefault(
      typeof __T3CODE_BUILD_BETA_PASS_ISSUER__ === "undefined"
        ? ""
        : __T3CODE_BUILD_BETA_PASS_ISSUER__,
    ),
  ),
  publicKeys: Config.String("T3CODE_BETA_PASS_PUBLIC_KEYS").pipe(
    Config.withDefault(
      typeof __T3CODE_BUILD_BETA_PASS_PUBLIC_KEYS__ === "undefined"
        ? ""
        : __T3CODE_BUILD_BETA_PASS_PUBLIC_KEYS__,
    ),
  ),
});

type Refusal = EnvironmentAuth.ServerAuthInvalidCredentialError;
type ShownPass = { readonly until: number };

/** Work no session asked for: a member's agents go on when the member may not. */
const AGENT = "agent";

/** Whose admission a signed URL depends on, when this fiber makes one. */
export const CurrentPrincipal = Context.Reference<string | undefined>(
  "t3/multiplayer/BetaGate/CurrentPrincipal",
  { defaultValue: () => undefined },
);

export class BetaGate extends Context.Service<
  BetaGate,
  {
    /** False for a personal environment, a build without the gate, and while only reporting. */
    readonly isEnforced: boolean;
    /**
     * Checks the pass the current request shows. Call it before anything is spent or written.
     * Undefined where nobody needs one.
     */
    readonly requirePass: Effect.Effect<
      ShownPass | undefined,
      Refusal | EnvironmentAuth.ServerAuthInternalError
    >;
    readonly admitSession: (
      sessionId: AuthSessionId,
      pass: ShownPass | undefined,
    ) => Effect.Effect<void>;
    /** `member:<id>`, `invited:<id>` or `session:<id>`. Undefined is nobody, who is refused. */
    readonly admits: (principal: string | undefined) => Effect.Effect<boolean>;
    readonly clear: (principal: string) => Effect.Effect<void>;
    /** Signed URLs made by the effect work while this session's person is admitted. */
    readonly runAsSession: (
      sessionId: string | undefined,
    ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** Asks for a sign-in the page at this origin can finish. */
    readonly signInUrl: (input: {
      readonly origin: string;
      readonly jkt: string;
      readonly request: BetaSignInRequest;
    }) => Effect.Effect<string | undefined>;
  }
>()("t3/multiplayer/BetaGate") {}

const off = BetaGate.of({
  isEnforced: false,
  requirePass: Effect.void as Effect.Effect<undefined>,
  admitSession: Effect.fnUntraced(function* () {}),
  // oxlint-disable-next-line require-yield -- Without a gate everyone is admitted.
  admits: Effect.fnUntraced(function* () {
    return true;
  }),
  clear: Effect.fnUntraced(function* () {}),
  runAsSession: () => (effect) => effect,
  // oxlint-disable-next-line require-yield -- Without a gate there is nothing to ask for.
  signInUrl: Effect.fnUntraced(function* () {
    return undefined;
  }),
});
export const layerOff = Layer.succeed(BetaGate, off);

/** Read without requiring the gate, since a signed URL that names nobody is refused where one is. */
export const runAsSession = Effect.map(
  Effect.serviceOption(BetaGate),
  (gate) => Option.getOrElse(gate, () => off).runAsSession,
);

const refusal = (diagnostic: string) =>
  new EnvironmentAuth.ServerAuthInvalidCredentialError({
    diagnostic,
    credentialFailureReason: "beta_pass_required",
  });

const admit = (sql: SqlClient.SqlClient, principal: string, until: number, now: number) =>
  Effect.andThen(
    sql`DELETE FROM shared_beta_admissions WHERE pass_until <= ${now}`,
    sql`INSERT INTO shared_beta_admissions (principal, pass_until) VALUES (${principal}, ${until})
      ON CONFLICT (principal) DO UPDATE SET pass_until = max(pass_until, excluded.pass_until)`,
  );

/** Lets a command on this machine use the running server with a session it made for itself. */
export const admitHostSession = Effect.fn("BetaGate.admitHostSession")(function* (session: {
  readonly sessionId: AuthSessionId;
  readonly expiresAt: DateTime.DateTime;
}) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT 1 FROM sqlite_master WHERE name = 'shared_beta_admissions'`.pipe(Effect.orDie);
  if (tables.length === 0) return;
  yield* admit(
    sql,
    `session:${session.sessionId}`,
    session.expiresAt.epochMilliseconds,
    yield* Clock.currentTimeMillis,
  ).pipe(Effect.orDie);
});

const spkiOf = (pem: string) =>
  Base64.decode(pem.replace(/-----(BEGIN|END) PUBLIC KEY-----|\s+/gu, "")).pipe(
    Result.map(Base64Url.encode),
    Result.getOrThrow,
  );

/** Undefined where there is no gate. */
const makeGate = Effect.gen(function* () {
  const store = yield* MultiplayerStore.MultiplayerStore;
  // Read from the database once, as an environment becomes a commons before it starts, for good.
  if (!store.isShared()) return undefined;
  const values = yield* buildValues;
  const pinned = yield* Effect.sync(() => betaPassIssuer(values.issuer, values.publicKeys));
  const config = yield* ServerConfig.ServerConfig;
  const mode =
    config.betaGate ??
    (yield* Config.schema(ServerConfig.BetaGateMode, "T3CODE_BETA_GATE").pipe(
      Config.withDefault("enforce" as const),
    ));
  if (pinned === undefined || mode === "off") return undefined;
  const isEnforced = mode === "enforce";

  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const signingKey = yield* EnvironmentSigningKey;
  const origins = yield* emailOrigins;
  const environment = {
    id: yield* (yield* ServerEnvironment.ServerEnvironmentIdentity).getEnvironmentId,
    keyThumbprint: hostKeyThumbprint(signingKey.publicKey) ?? undefined,
  };
  yield* sql`CREATE TABLE IF NOT EXISTS shared_beta_admissions (
    principal TEXT PRIMARY KEY, pass_until INTEGER NOT NULL)`;

  /** A device of a person stands for them, and so does a link. Any other session is only itself. */
  const principalOf = Effect.fn("BetaGate.principalOf")(
    function* (sessionId: string) {
      const [row] = yield* sql<{
        subject: string;
        member_id: string | null;
        person_id: string | null;
        app: string | null;
      }>`SELECT s.subject, l.member_id, f.person_id, a.name AS app FROM auth_sessions s
        LEFT JOIN shared_link_sessions l ON l.session_id = s.session_id
        LEFT JOIN shared_thread_follow_sessions f ON f.session_id = s.session_id
        LEFT JOIN shared_app_sessions a ON a.session_id = s.session_id
        WHERE s.session_id = ${sessionId}`;
      if (row === undefined) return undefined;
      if (isPersonSubject(row.subject)) return row.subject;
      if (row.subject !== EnvironmentAuth.MCP_CLIENT_SUBJECT) return `session:${sessionId}`;
      if (row.app !== null) return `session:${sessionId}`;
      if ((row.member_id === null) === (row.person_id === null)) return undefined;
      return row.member_id === null ? invitedId(row.person_id!) : `member:${row.member_id}`;
    },
    Effect.tapError((cause) => Effect.logError("Could not read whose session this is.", { cause })),
    Effect.orElseSucceed(() => undefined),
  );

  const admittedUntil = (principal: string | undefined) =>
    principal === undefined
      ? Effect.succeed(0)
      : sql<{ pass_until: number }>`
          SELECT pass_until FROM shared_beta_admissions WHERE principal = ${principal}`.pipe(
          Effect.map(([row]) => row?.pass_until ?? 0),
          Effect.tapError((cause) => Effect.logError("Could not read the beta gate.", { cause })),
          Effect.orElseSucceed(() => 0),
        );

  const reported = new Set<string>();
  const report = (who: string) =>
    Effect.suspend(() => {
      if (reported.has(who)) return Effect.void;
      reported.add(who);
      return Effect.logWarning("The beta gate would refuse this.", { who });
    });

  const admits: BetaGate["Service"]["admits"] = Effect.fn("BetaGate.admits")(function* (principal) {
    if (
      principal === AGENT ||
      (yield* admittedUntil(principal)) > (yield* Clock.currentTimeMillis)
    ) {
      return true;
    }
    if (isEnforced) return false;
    yield* report(principal ?? "a session of nobody known");
    return true;
  });

  const requirePass: BetaGate["Service"]["requirePass"] = Effect.gen(function* () {
    const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
    const token = Option.getOrUndefined(request)?.headers[BETA_PASS_HEADER];
    const now = yield* Clock.currentTimeMillis;
    const claims =
      token === undefined ? undefined : readBetaPass(pinned, token, Math.floor(now / 1000));
    if (Option.isNone(request) || token === undefined || claims === undefined) {
      return yield* refusal("This commons needs a current beta pass.");
    }
    if (!isBetaPassFor(claims, environment)) {
      return yield* refusal("The beta pass is not for this commons.");
    }
    const proof = yield* checkRequestDpopProof({
      request: request.value,
      proof: request.value.headers[BETA_PASS_PROOF_HEADER] ?? "",
      expectedThumbprint: claims.cnf.jkt,
      expectedAccessToken: token,
    }).pipe(
      Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
      Effect.provideService(Digest.Digest, digest),
    );
    yield* proof.consume;
    return { until: claims.exp * 1000 };
  }).pipe(
    Effect.catchTags({
      ServerAuthInvalidCredentialError: (error) =>
        isEnforced
          ? Effect.fail(error)
          : Effect.as(report("someone new without a pass"), undefined),
    }),
    Effect.withSpan("BetaGate.requirePass"),
  );

  /** A person who was removed has no sign-in left to show a pass for. */
  const isStillHere = (principal: string) =>
    isInvitedId(principal)
      ? isInvited(sql, principal)
      : principal.startsWith("member:")
        ? store.isActive(MemberId.make(principal.slice("member:".length)))
        : Effect.succeed(true);

  const cleared = yield* PubSub.unbounded<string>();
  const service = BetaGate.of({
    isEnforced,
    requirePass,
    admits,
    admitSession: Effect.fn("BetaGate.admitSession")(function* (sessionId, pass) {
      if (pass === undefined) return;
      // One transaction, so a removal, which clears the admission last, cannot be outrun.
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const live = yield* sql`SELECT 1 FROM auth_sessions
              WHERE session_id = ${sessionId} AND revoked_at IS NULL`;
            const principal = live.length === 0 ? undefined : yield* principalOf(sessionId);
            if (principal === undefined || !(yield* isStillHere(principal))) return;
            yield* admit(sql, principal, pass.until, yield* Clock.currentTimeMillis);
          }),
        )
        .pipe(Effect.orDie);
    }),
    clear: Effect.fn("BetaGate.clear")(function* (principal) {
      yield* sql`DELETE FROM shared_beta_admissions WHERE principal = ${principal}`.pipe(
        Effect.orDie,
      );
      yield* PubSub.publish(cleared, principal);
    }),
    runAsSession: (sessionId) =>
      Effect.provideServiceEffect(
        CurrentPrincipal,
        sessionId === undefined ? Effect.succeed(AGENT) : principalOf(sessionId),
      ),
    signInUrl: Effect.fn("BetaGate.signInUrl")(
      function* ({ origin, jkt, request }) {
        if (!origin.startsWith("https://") || !origins.has(origin)) return undefined;
        const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const url = new URL("/pass", pinned.issuer);
        url.searchParams.set(
          "req",
          yield* signingKey.sign({
            typ: BETA_PASS_REQUEST_TYP,
            payload: {
              aud: pinned.issuer,
              envId: environment.id,
              envKey: spkiOf(signingKey.publicKey),
              origin,
              callback: `${origin}/pair`,
              nonce: request.nonce,
              device: request.device,
              jkt,
              iat,
              exp: iat + 300,
            },
          }),
        );
        return url.href;
      },
      Effect.tapError((cause) => Effect.logError("Could not ask for a beta sign-in.", { cause })),
      Effect.orElseSucceed(() => undefined),
    ),
  });

  /** Completes when the session's person has no pass left. A new pass in time moves it on. */
  const awaitLapse = Effect.fnUntraced(function* (sessionId: string) {
    if (!isEnforced) return yield* Effect.never;
    const clears = yield* PubSub.subscribe(cleared);
    while (true) {
      const until = yield* admittedUntil(yield* principalOf(sessionId));
      const remaining = until - (yield* Clock.currentTimeMillis);
      if (remaining <= 0) return;
      yield* PubSub.take(clears).pipe(Effect.timeoutOption(Duration.millis(remaining)));
    }
  }, Effect.scoped);

  return { service, principalOf, awaitLapse };
});

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const signer = yield* AssetSigner.AssetSigner;
    const gate = yield* makeGate;
    if (gate === undefined) {
      return Context.make(BetaGate, off).pipe(
        Context.add(EnvironmentAuth.EnvironmentAuth, auth),
        Context.add(SessionStore.SessionStore, sessions),
        Context.add(AssetSigner.AssetSigner, signer),
      );
    }
    const { service, principalOf, awaitLapse } = gate;

    const isAdmitted = (sessionId: string) =>
      Effect.flatMap(principalOf(sessionId), service.admits);
    const check = (sessionId: string) =>
      Effect.flatMap(isAdmitted(sessionId), (admitted) =>
        admitted ? Effect.void : Effect.fail(refusal("Nobody showed a current beta pass.")),
      );
    const admitToken = Effect.fnUntraced(function* (token: string, pass: ShownPass | undefined) {
      const session = yield* sessions.verify(token).pipe(Effect.option);
      if (Option.isSome(session)) yield* service.admitSession(session.value.sessionId, pass);
    });

    const gatedAuth = EnvironmentAuth.EnvironmentAuth.of({
      ...auth,
      getSessionState: Effect.fn("BetaGate.getSessionState")(function* (request) {
        const state = yield* auth.getSessionState(request);
        const isOpen =
          !service.isEnforced ||
          (state.sessionId !== undefined && (yield* isAdmitted(state.sessionId)));
        return isOpen ? state : { ...state, betaPassRequired: true };
      }),
      createBrowserSession: Effect.fn("BetaGate.createBrowserSession")(function* (...input) {
        const pass = yield* service.requirePass;
        const created = yield* auth.createBrowserSession(...input);
        yield* admitToken(created.sessionToken, pass);
        return created;
      }),
      exchangeBootstrapCredentialForAccessToken: Effect.fn("BetaGate.exchangeCredential")(
        function* (...input) {
          const pass = yield* service.requirePass;
          const issued = yield* auth.exchangeBootstrapCredentialForAccessToken(...input);
          yield* admitToken(issued.access_token, pass);
          return issued;
        },
      ),
      renewAccessToken: Effect.fn("BetaGate.renewAccessToken")(
        function* (token, thumbprint, consumeProof) {
          let admission: Parameters<typeof service.admitSession> | undefined;
          const renewed = yield* auth.renewAccessToken(
            token,
            thumbprint,
            consumeProof,
            Effect.fnUntraced(function* (sessionId) {
              // Someone back from a week away has a new pass and only this request to show it in.
              if (!(yield* isAdmitted(sessionId))) {
                admission = [sessionId, yield* service.requirePass];
              }
            }),
          );
          if (admission !== undefined) yield* service.admitSession(...admission);
          return renewed;
        },
      ),
      authenticateHttpRequest: Effect.fn("BetaGate.authenticateHttpRequest")(function* (request) {
        const session = yield* auth.authenticateHttpRequest(request);
        if (request.url.split("?", 1)[0] !== BETA_PASS_PATH) yield* check(session.sessionId);
        return session;
      }),
      authenticateWebSocketUpgrade: Effect.fn("BetaGate.authenticateWebSocketUpgrade")(function* (
        ...input
      ) {
        const session = yield* auth.authenticateWebSocketUpgrade(...input);
        yield* check(session.sessionId);
        return session;
      }),
      authenticateMcpClient: Effect.fn("BetaGate.authenticateMcpClient")(function* (request) {
        return yield* auth.authenticateMcpClient(request, check);
      }),
    });

    const gatedSessions = SessionStore.SessionStore.of({
      ...sessions,
      awaitInvalidation: Effect.fnUntraced(function* (sessionId, proofKeyThumbprint) {
        yield* Effect.raceFirst(
          sessions.awaitInvalidation(sessionId, proofKeyThumbprint),
          awaitLapse(sessionId),
        );
      }),
    });

    /** Names whose URL it is inside the signature: `<signature>~<principal>`. */
    const gatedSigner = AssetSigner.AssetSigner.of({
      sign: Effect.fnUntraced(function* (payload) {
        const principal = yield* CurrentPrincipal;
        // The proof an app document shows is compared with itself and opens nothing.
        if (principal === undefined || payload.startsWith("mcp-app-document:")) {
          return yield* signer.sign(payload);
        }
        const who = Base64Url.encode(principal);
        return `${yield* signer.sign(`${payload}~${who}`)}~${who}`;
      }),
      verify: Effect.fnUntraced(function* (payload, signature) {
        const [own, who, extra] = signature.split("~");
        if (extra !== undefined) return false;
        if (who === undefined) {
          if (!(yield* signer.verify(payload, signature))) return false;
          return yield* service.admits(undefined);
        }
        if (!(yield* signer.verify(`${payload}~${who}`, own!))) return false;
        return yield* service.admits(
          Option.getOrUndefined(Result.getSuccess(Base64Url.decodeString(who))),
        );
      }),
    });

    return Context.make(BetaGate, service).pipe(
      Context.add(EnvironmentAuth.EnvironmentAuth, gatedAuth),
      Context.add(SessionStore.SessionStore, gatedSessions),
      Context.add(AssetSigner.AssetSigner, gatedSigner),
    );
  }),
);

const noStore = { "cache-control": "no-store" };

const respondToRefusal = <R>(
  effect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    EnvironmentAuth.ServerAuthCredentialError | EnvironmentAuth.ServerAuthInternalError,
    R
  >,
) =>
  // In the standalone executable these routes share a module with the auth service.
  Effect.suspend(() =>
    effect.pipe(
      Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
        failEnvironmentAuthInvalid(
          EnvironmentAuth.serverAuthCredentialReason(error),
          EnvironmentAuth.serverAuthDpopFailureReason(error),
          EnvironmentAuth.serverAuthCredentialFailureReason(error),
        ),
      ),
      Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
        failEnvironmentInternal("internal_error", error),
      ),
      Effect.catchTags({
        EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
        EnvironmentInternalError: HttpServerRespondable.toResponse,
      }),
    ),
  );

export const layerRoutes = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    BETA_PASS_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const gate = yield* BetaGate;
      const session = yield* auth.authenticateHttpRequest(request);
      const pass = yield* gate.requirePass;
      yield* gate.admitSession(session.sessionId, pass);
      return HttpServerResponse.empty({ status: 204, headers: noStore });
    }).pipe(respondToRefusal),
  ),
  HttpRouter.add(
    "POST",
    BETA_SIGN_IN_PATH,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const gate = yield* BetaGate;
      const body = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(1024)),
        Effect.flatMap(Schema.decodeUnknownEffect(BetaSignInRequest)),
        Effect.option,
      );
      const proof = yield* checkRequestDpopProof({ request });
      const origin = Option.map(requestUrl(request), (url) => url.origin);
      const url =
        Option.isSome(body) && Option.isSome(origin)
          ? yield* gate.signInUrl({
              origin: origin.value,
              jkt: proof.thumbprint,
              request: body.value,
            })
          : undefined;
      return url === undefined
        ? HttpServerResponse.jsonUnsafe(
            { reason: "unavailable" },
            { status: 403, headers: noStore },
          )
        : HttpServerResponse.jsonUnsafe({ url }, { headers: noStore });
    }).pipe(respondToRefusal),
  ),
);
