import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { MEMBER_ENROLL_PATH, MemberId } from "@t3tools/contracts/multiplayer";
import { BETA_PASS_PATH, BETA_SIGN_IN_PATH } from "@t3tools/shared/betaPass";
import { EMAIL_ATTESTATION_TYP } from "@t3tools/shared/emailAttestation";
import { hostKeyThumbprint } from "@t3tools/shared/hostRequest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as AssetSigner from "../assets/AssetSigner.ts";
import { makeDpopKey } from "../auth/dpop.testkit.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BetaGate from "./BetaGate.ts";
import {
  betaBuildValues,
  current,
  issuePass,
  issuer,
  nowSeconds,
  type Pass,
  showing,
  spare,
  stranger,
} from "./BetaGate.testkit.ts";
import * as Enrollment from "./Enrollment.ts";
import * as MultiplayerHttp from "./http.ts";
import * as MemberLinks from "./MemberLinks.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

const origin = "https://box.example.com";
const layerWith = (
  options: { mode?: string; hasBuildValues?: boolean; isCommons?: boolean } = {},
) =>
  BetaGate.layer.pipe(
    Layer.provideMerge(MemberLinks.layerAuth),
    Layer.provideMerge(Layer.merge(EnvironmentAuth.layer, AssetSigner.layer)),
    Layer.provideMerge(MultiplayerStore.layer.pipe(Layer.provide(ProjectionStore.layer))),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.gen(function* () {
          if (options.isCommons === false) return;
          yield* MultiplayerStore.recordShared(yield* SqlClient.SqlClient);
        }),
      ).pipe(Layer.provideMerge(Sqlite.layerMemory)),
    ),
    Layer.provideMerge(EnvironmentKeys.layer),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ServerEnvironment.layerIdentity),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          ...(options.hasBuildValues === false ? {} : betaBuildValues),
          T3CODE_EMAIL_ORIGINS: origin,
          ...(options.mode === undefined ? {} : { T3CODE_BETA_GATE: options.mode }),
        }),
      ),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-beta-gate-test-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const requestWith = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  HttpServerRequest.fromWeb(
    new Request(origin + path, {
      method,
      headers: { host: "box.example.com", "x-forwarded-proto": "https", ...headers },
    }),
  );
const during = (headers: Record<string, string>, method = "POST", path = "/oauth/token") =>
  Effect.provideService(HttpServerRequest.HttpServerRequest, requestWith(path, headers, method));

const refused = { credentialFailureReason: "beta_pass_required" };
const alice = MemberId.make("alice");
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const get = Effect.fnUntraced(function* (token: string, path = "/api/orchestration/snapshot") {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth.authenticateHttpRequest(requestWith(path, bearer(token)));
});
/** Redeems a one-time code the way `/oauth/token` does. */
const redeem = Effect.fnUntraced(function* (code: string, pass?: Pass) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth
    .exchangeBootstrapCredentialForAccessToken(code, undefined, { deviceType: "desktop" })
    .pipe(during(yield* showing(pass, "POST", origin + "/oauth/token")));
});
const ownerCode = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return (yield* auth.issuePairingCredential()).credential;
});
const memberCode = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return (yield* auth.createPairingLink({ subject: MultiplayerStore.memberSubject(alice) }))
    .credential;
});

it.effect("a pass is checked before a code is spent, and admits the session it was shown for", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const code = yield* ownerCode;
    const pass = yield* issuePass();
    const { id, thumbprint } = yield* Effect.all({
      id: Effect.flatMap(ServerEnvironment.ServerEnvironmentIdentity, (e) => e.getEnvironmentId),
      thumbprint: Effect.map(EnvironmentKeys.EnvironmentSigningKey, (key) =>
        hostKeyThumbprint(key.publicKey),
      ),
    });
    const iat = yield* nowSeconds;
    for (const wrong of [
      undefined,
      yield* issuePass({ aud: "z3-app" }),
      yield* issuePass({ aud: "env:other", env_key: thumbprint }),
      yield* issuePass({ aud: `env:${id}`, env_key: "other" }),
      yield* issuePass({ aud: `env:${id}` }),
      yield* issuePass({ iss: "https://other.example.com" }),
      yield* issuePass({ iat: iat - 100, exp: iat }),
      yield* issuePass({ exp: iat + 73 * 3600 }),
      yield* issuePass({}, stranger),
      yield* issuePass({}, current, undefined, EMAIL_ATTESTATION_TYP),
    ]) {
      expect(yield* Effect.flip(redeem(code, wrong))).toMatchObject(refused);
    }
    // Someone who has read a pass has not its key, and cannot use the proof beside it again.
    expect(yield* Effect.flip(redeem(code, { ...pass, key: makeDpopKey() }))).toMatchObject({
      dpopFailureReason: "key_mismatch",
    });
    const shown = yield* showing(pass, "POST", origin + "/oauth/token");
    const exchange = (credential: string) =>
      auth
        .exchangeBootstrapCredentialForAccessToken(credential, undefined, { deviceType: "desktop" })
        .pipe(during(shown));
    const first = yield* exchange(code);
    const secondCode = yield* ownerCode;
    expect(yield* Effect.flip(exchange(secondCode))).toMatchObject({ dpopFailureReason: "replay" });
    yield* get(first.access_token);

    // The spare key signs too, for this one commons as well as for any.
    const own = { aud: `env:${id}`, env_key: thumbprint };
    yield* redeem(secondCode, yield* issuePass(own, spare));

    // An owner's two devices are two sessions of nobody by name. One does not admit the other.
    const other = yield* auth.issueSession();
    expect(yield* Effect.flip(get(other.token))).toMatchObject(refused);
    const { ticket } = yield* auth.issueWebSocketTicket(other);
    const upgrade = requestWith(`/ws?wsTicket=${encodeURIComponent(Redacted.value(ticket))}`);
    expect(yield* Effect.flip(auth.authenticateWebSocketUpgrade(upgrade, "rpc"))).toMatchObject(
      refused,
    );
    const state = requestWith("/api/auth/session", bearer(other.token));
    expect(yield* auth.getSessionState(state)).toMatchObject({
      authenticated: true,
      betaPassRequired: true,
    });
    // A command on this machine writes the row itself.
    yield* BetaGate.admitHostSession(other);
    yield* get(other.token);
    expect(yield* auth.getSessionState(state)).not.toHaveProperty("betaPassRequired");

    const browserCode = yield* ownerCode;
    const browser = (pass?: Pass) =>
      Effect.flatMap(showing(pass, "POST", origin + "/api/auth/browser-session"), (headers) =>
        auth
          .createBrowserSession(browserCode, { deviceType: "desktop" })
          .pipe(during(headers, "POST", "/api/auth/browser-session")),
      );
    expect(yield* Effect.flip(browser())).toMatchObject(refused);
    yield* browser(pass);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("an app needs an owner with a pass to let it in, and none of its own after that", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const oauth = yield* McpOAuth.McpOAuth;
    const gate = yield* BetaGate.BetaGate;
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const urls = { issuer: origin, resource: `${origin}/mcp` };
    const client = yield* oauth.register({ client_name: "Claude", redirect_uris: [redirectUri] });
    const authorization = yield* oauth.validateAuthorization({
      urls,
      request: {
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: redirectUri,
        code_challenge: "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c",
        code_challenge_method: "S256",
      },
    });
    const path = "/api/auth/browser-session";
    const shown = yield* showing(yield* issuePass(), "POST", origin + path);
    const { sessionToken } = yield* auth
      .createBrowserSession(yield* ownerCode, { deviceType: "desktop" })
      .pipe(during(shown, "POST", path));
    const sessions = yield* SessionStore.SessionStore;
    const owner = `session:${(yield* sessions.verify(sessionToken)).sessionId}`;
    const cookie = { cookie: `${sessions.cookieName}=${sessionToken}` };
    const request = requestWith("/oauth/mcp/decision", cookie, "POST");
    const connect = Effect.gen(function* () {
      const approving = yield* oauth.approvingSession(request, authorization);
      const approved = yield* oauth.approve({
        request,
        authorization,
        decision: {
          _tag: "browser-session",
          access: "read-only",
          csrfToken: approving?.csrfToken ?? "",
        },
      });
      const issued = yield* oauth.exchangeCode({
        request: requestWith("/oauth/token", {}, "POST"),
        urls,
        token: {
          grant_type: "authorization_code",
          code: Redacted.make(new URL(approved).searchParams.get("code") ?? ""),
          redirect_uri: redirectUri,
          client_id: client.clientId,
          code_verifier: Redacted.make("a".repeat(43) + "-verifier-for-tests"),
        },
      });
      return auth.authenticateMcpClient(requestWith("/mcp", bearer(issued.access_token), "POST"));
    });
    const first = yield* connect;
    const second = yield* connect;
    const { sessionId } = yield* first;
    // The owner's pass runs out. The app stays until it is disconnected or its token expires.
    yield* gate.clear(owner);
    expect(yield* oauth.approvingSession(request, authorization)).toBeUndefined();
    expect(yield* first).toMatchObject({
      commonsApp: { name: "Claude", canComment: false },
      access: "read-only",
    });
    yield* gate.clear(`session:${sessionId}`);
    expect(yield* Effect.flip(first)).toMatchObject(refused);
    yield* TestClock.adjust("29 days");
    yield* second;
    yield* TestClock.adjust("2 days");
    yield* Effect.flip(second);
  }).pipe(
    Effect.provide(
      MemberLinks.layerOAuth.pipe(
        Layer.provide(McpOAuth.layer.pipe(Layer.provide(ManagedPolicy.layerTest()))),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provideMerge(layerWith()),
      ),
    ),
  ),
);

it.effect("a person's devices and links stop together 72 hours after their last pass", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const gate = yield* BetaGate.BetaGate;
    const sql = yield* SqlClient.SqlClient;
    const signer = yield* AssetSigner.AssetSigner;
    yield* store.saveMember({ id: alice, name: "Alice", removed: false });

    const key = makeDpopKey();
    const pass = yield* issuePass({}, current, key);
    const device = yield* auth
      .exchangeBootstrapCredentialForAccessToken(
        yield* memberCode,
        undefined,
        { deviceType: "desktop" },
        { proofKeyThumbprint: key.thumbprint, consumeProof: Effect.void },
      )
      .pipe(during(yield* showing(pass, "POST", origin + "/oauth/token")));
    const deviceSession = yield* sessions.verify(device.access_token);

    const issueLink = auth.issueMcpClientSession({
      label: "Alice's laptop",
      access: "read-only",
      peerLink: true,
      client: { deviceType: "bot" },
    });
    const link = yield* issueLink;
    const useLink = auth.authenticateMcpClient(requestWith("/mcp", bearer(link.token)));
    // A link nobody is recorded for stands for nobody.
    expect(yield* Effect.flip(useLink)).toMatchObject(refused);
    yield* store.bindLinkSession(link.sessionId, {
      memberId: alice,
      environmentId: EnvironmentId.make("laptop"),
      label: "Alice's laptop",
      access: "read-only",
    });
    yield* useLink;

    const signedFor = (sessionId: string) => gate.runAsSession(sessionId)(signer.sign("payload"));
    const signature = yield* signedFor(link.sessionId);
    const unlabelled = yield* signer.sign("payload");
    const agents = yield* gate.runAsSession(undefined)(signer.sign("payload"));
    const opens = (value: string) => signer.verify("payload", value);
    expect(yield* opens(signature)).toBe(true);
    expect(yield* opens(unlabelled)).toBe(false);
    expect(yield* opens(signature.split("~")[0]!)).toBe(false);
    expect(yield* opens(`${signature.split("~")[0]}~${agents.split("~")[1]}`)).toBe(false);
    expect(yield* opens(`${signature}~extra`)).toBe(false);

    const open = yield* Effect.forEach([deviceSession.sessionId, link.sessionId], (id) =>
      sessions.awaitInvalidation(id).pipe(Effect.forkChild),
    );
    const areOpen = Effect.sync(() => open.map((fiber) => fiber.pollUnsafe() === undefined));
    yield* TestClock.adjust("71 hours");
    const newer = yield* issuePass({}, current, key);
    const newPass = yield* gate.requirePass.pipe(
      during(yield* showing(newer, "POST", origin + "/oauth/token")),
    );
    yield* gate.admitSession(deviceSession.sessionId, newPass);
    yield* TestClock.adjust("71 hours");
    expect(yield* areOpen).toEqual([true, true]);
    yield* useLink;
    yield* TestClock.adjust("1 hour");
    expect(yield* areOpen).toEqual([false, false]);
    expect(yield* opens(signature)).toBe(false);
    expect(yield* opens(agents)).toBe(true);

    const expiryOf = (id: string) =>
      sql<{ expires_at: string }>`SELECT expires_at FROM auth_sessions WHERE session_id = ${id}`;
    const before = yield* Effect.all([expiryOf(link.sessionId), expiryOf(deviceSession.sessionId)]);
    const renew = auth.renewAccessToken(device.access_token, key.thumbprint, Effect.void);
    yield* TestClock.adjust("7 days");
    expect(yield* Effect.flip(useLink)).toMatchObject(refused);
    expect(yield* Effect.flip(renew)).toMatchObject(refused);
    expect(
      yield* Effect.all([expiryOf(link.sessionId), expiryOf(deviceSession.sessionId)]),
    ).toEqual(before);

    // Back from a week away, the device shows a new pass in the request that renews its session.
    const back = yield* issuePass({}, current, key);
    const showBack = showing(back, "POST", origin + "/oauth/token");
    const admissions = sql`SELECT principal FROM shared_beta_admissions`;
    const unproven = auth.renewAccessToken(
      device.access_token,
      key.thumbprint,
      Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
    );
    yield* Effect.flip(unproven.pipe(during(yield* showBack)));
    expect(yield* Effect.flip(useLink)).toMatchObject(refused);
    yield* renew.pipe(during(yield* showBack));
    yield* useLink;

    // Clearing an admission ends what is open at once, and nobody removed gets another.
    const connection = yield* sessions.awaitInvalidation(link.sessionId).pipe(Effect.forkChild);
    yield* TestClock.adjust("2 days");
    yield* store.saveMember({ id: alice, name: "Alice", removed: true });
    const expiry = yield* expiryOf(link.sessionId);
    yield* Effect.flip(useLink);
    expect(yield* expiryOf(link.sessionId)).toEqual(expiry);
    yield* gate.clear(MultiplayerStore.memberSubject(alice));
    yield* Fiber.join(connection);
    const until = { until: Number.MAX_SAFE_INTEGER };
    yield* gate.admitSession(link.sessionId, until);
    yield* store.saveMember({ id: alice, name: "Alice", removed: false });
    yield* auth.revokeSession(deviceSession.sessionId);
    yield* gate.admitSession(deviceSession.sessionId, until);
    expect(yield* admissions).toEqual([]);
    expect(yield* Effect.flip(useLink)).toMatchObject(refused);
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);

it.effect("reporting refuses nobody, and neither do other environments and builds", () =>
  Effect.gen(function* () {
    for (const options of [
      { mode: "report" },
      { mode: "off" },
      { isCommons: false },
      { hasBuildValues: false },
    ]) {
      yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const signer = yield* AssetSigner.AssetSigner;
        const issued = yield* redeem(yield* ownerCode);
        yield* get(issued.access_token);
        expect(
          yield* auth.getSessionState(
            requestWith("/api/auth/session", bearer(issued.access_token)),
          ),
        ).not.toHaveProperty("betaPassRequired");
        expect(yield* signer.verify("payload", yield* signer.sign("payload"))).toBe(true);
        expect((yield* BetaGate.BetaGate).isEnforced).toBe(false);
      }).pipe(Effect.provide(layerWith(options)));
    }
  }),
);

it.live("a page asks its commons for a sign-in and shows the pass it got", () =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const context = yield* Effect.context<
      | BetaGate.BetaGate
      | EnvironmentAuth.EnvironmentAuth
      | ServerSecretStore.ServerSecretStore
      | NodeServices.NodeServices
    >();
    const person = { pairingCredential: "code", memberId: alice, memberName: "Alice" };
    let enrolled = 0;
    const web = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          Layer.merge(BetaGate.layerRoutes, MultiplayerHttp.layer).pipe(
            Layer.provideMerge(
              Layer.succeed(
                Enrollment.Enrollment,
                Enrollment.Enrollment.of({
                  challenge: () => Effect.die("unused"),
                  enroll: () => Effect.sync(() => (enrolled++, { ...person })),
                }),
              ),
            ),
            Layer.provideMerge(Layer.succeedContext(context)),
          ),
          { disableLogger: true },
        ),
      ),
      ({ dispose }) => Effect.promise(dispose),
    );
    const post = (path: string, headers: Record<string, string>, body?: unknown) =>
      Effect.promise(() =>
        web.handler(
          new Request(origin + path, {
            method: "POST",
            headers: { host: "box.example.com", "x-forwarded-proto": "https", ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
          Context.empty() as never,
        ),
      );
    const key = makeDpopKey();
    const iat = yield* nowSeconds;
    const dpop = key.sign({ method: "POST", url: origin + BETA_SIGN_IN_PATH, token: "", iat });
    const asked = yield* post(
      BETA_SIGN_IN_PATH,
      { dpop },
      { nonce: "n".repeat(43), device: "Mac" },
    );
    const { url } = (yield* Effect.promise(() => asked.json())) as { url: string };
    const claims = JSON.parse(
      Buffer.from(new URL(url).searchParams.get("req")!.split(".")[1]!, "base64url").toString(),
    );
    expect(claims).toMatchObject({
      aud: issuer,
      origin,
      callback: `${origin}/pair`,
      jkt: key.thumbprint,
      nonce: "n".repeat(43),
    });

    const session = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
    const pass = yield* issuePass({}, current, key);
    expect((yield* post(BETA_PASS_PATH, bearer(session.token))).status).toBe(401);
    const headers = yield* showing(pass, "POST", origin + BETA_PASS_PATH);
    expect((yield* post(BETA_PASS_PATH, headers)).status).toBe(401);
    const shown = yield* showing(pass, "POST", origin + BETA_PASS_PATH);
    expect((yield* post(BETA_PASS_PATH, { ...bearer(session.token), ...shown })).status).toBe(204);
    yield* get(session.token);

    // Enrollment and invitations, by key or email, all arrive here.
    const enrollUrl = origin + MEMBER_ENROLL_PATH;
    const enroll = Effect.fnUntraced(function* (pass?: Pass) {
      const own = key.sign({ method: "POST", url: enrollUrl, token: "", iat: yield* nowSeconds });
      const headers = { dpop: own, ...(yield* showing(pass, "POST", enrollUrl)) };
      const answer = yield* post(MEMBER_ENROLL_PATH, headers, { challengeToken: "challenge" });
      return yield* Effect.promise(() => answer.json());
    });
    expect(yield* enroll()).toEqual({ reason: "beta_pass_required" });
    expect(enrolled).toBe(0);
    expect(yield* enroll(pass)).toEqual(person);
  }).pipe(Effect.scoped, Effect.provide(layerWith())),
);
