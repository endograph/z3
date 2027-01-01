// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";

import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthStandardClientScopes, MCP_PEER_LINK_SOFTWARE_ID } from "@t3tools/contracts/auth";
import { type AuthSessionId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  COMMONS_SIGN_IN_PATH,
  MEMBER_SIGN_IN_FINISH_PATH,
  MEMBER_SIGN_IN_START_PATH,
  MemberEnrollResponse,
  type MemberId,
  MemberSignInFinishRequest,
  MemberSignInStart,
  type MemberKeyProof,
  type MultiplayerAction,
  NormalizedEmail,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import { threadInviteToken } from "@t3tools/shared/remote";
import { SIGN_IN_CALLBACK } from "@t3tools/shared/signInCallback";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";

import { makeDpopKey } from "../auth/dpop.testkit.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { makeAuthorizer } from "./Authorizer.ts";
import {
  enrollMember,
  type MemberDevice,
  secureMemberIdentity,
} from "../../../../packages/client-runtime/src/memberEnrollment.ts";
import { changeSignIn } from "./changeSignIn.ts";
import { httpLayerOf, layerWith } from "./commons.testkit.ts";
import * as CommonsSignIn from "./CommonsSignIn.ts";
import * as Enrollment from "./Enrollment.ts";
import { makeFakeAuthorizer, Z3_ISSUER, z3Subject } from "./fakeAuthorizer.testkit.ts";
import { admit, provision } from "./grants.ts";
import * as Multiplayer from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { invitedId } from "./threadInvites.ts";
import {
  admitHostSession,
  admitRecovery,
  type SignInLength,
  type SignInSetting,
} from "./signInRecords.ts";
import type { SignInDefaults } from "./signInService.ts";
import { upgradeSignIn } from "./upgradeSignIn.ts";

const origin = "https://commons.example.com";
const issuer = "https://id.example.com";
const clientId = "z3 commons";
const asEmail = Schema.decodeSync(NormalizedEmail);
const owner = { memberId: OWNER_MEMBER_ID, scopes: AuthStandardClientScopes };
const decodeStart = Schema.decodeUnknownEffect(MemberSignInStart);
const decodeFinish = Schema.decodeUnknownSync(Schema.fromJsonString(MemberSignInFinishRequest));
const decodePerson = Schema.decodeUnknownEffect(MemberEnrollResponse);
const alice = asEmail("alice@example.com");
const requestWith = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  HttpServerRequest.fromWeb(
    new Request(origin + path, {
      method,
      headers: { host: "commons.example.com", "x-forwarded-proto": "https", ...headers },
    }),
  );
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const layerHttp = (answer: (request: Request) => Promise<Response>) =>
  httpLayerOf(async (request) => {
    if (request.url.startsWith(issuer)) {
      expect(request.headers.has("traceparent") || request.headers.has("b3")).toBe(false);
    }
    return answer(request);
  });

/** An invitation to a single thread, in the form its links have. */
const inviteId = "i".repeat(43);
/** Z3's service beside links and keys, which is what a commons has that nobody set anything for. */
const z3: SignInSetting = { issuer: Z3_ISSUER, clientId: undefined, lasts: undefined };
const defaults: SignInDefaults = {
  issuer: Z3_ISSUER,
  isInvalid: false,
  leftovers: [],
  attester: undefined,
  namedAnother: false,
};

const layerCommons = (
  signIn: SignInSetting | undefined,
  answer: (request: Request) => Promise<Response>,
  prepare: (sql: SqlClient.SqlClient) => Effect.Effect<void, SqlError.SqlError>,
  database: SqlClient.SqlClient | undefined,
  origins: ReadonlyArray<string>,
  config: Record<string, string> | undefined,
) => {
  const layerNewDatabase = Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* MultiplayerStore.recordShared(sql, origins, signIn);
      yield* sql.withTransaction(
        provision(sql, [], [{ name: "Alice", email: alice, keys: [] }], "owner@example.com"),
      );
      yield* prepare(sql);
    }).pipe(Effect.orDie),
  ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer))));
  const layerDatabase =
    database === undefined ? layerNewDatabase : Layer.succeed(SqlClient.SqlClient, database);
  return layerWith(layerDatabase, config, layerHttp(answer), origins).pipe(
    Layer.provideMerge(Layer.merge(NodeServices.layer, PlatformCrypto.layer)),
  );
};

type Key = ReturnType<typeof makeDpopKey>;
/** What someone brings besides their email: a link, and a key that signs for this attempt. */
interface SignInParts {
  readonly inviteToken?: string;
  readonly prove?: (attempt: string, device: Key) => Effect.Effect<MemberKeyProof>;
}
interface Returned {
  readonly status: number;
  readonly location: URL | undefined;
  readonly headers: Headers;
  readonly text: string;
}

/** A commons whose people sign in at a fake service, asked by HTTP the way apps do. */
const makeCommons = Effect.fnUntraced(function* (
  options: {
    readonly lasts?: SignInLength;
    /** At Z3's service, beside links and keys. */
    readonly isPlain?: boolean;
    readonly prepare?: Parameters<typeof layerCommons>[2];
    /** That of a commons from before, which starts again with it. */
    readonly database?: SqlClient.SqlClient;
    /** The client at the service, where it is another. */
    readonly client?: string;
    /** The service does not answer yet when this starts. */
    readonly isDown?: boolean;
    readonly origins?: ReadonlyArray<string>;
    readonly config?: Record<string, string>;
  } = {},
) {
  const clock = yield* Clock.Clock;
  const service = makeFakeAuthorizer({
    ...(options.isPlain ? { issuer: Z3_ISSUER } : { issuer, clientId: options.client ?? clientId }),
    now: () => clock.currentTimeMillisUnsafe(),
  });
  service.isDown = options.isDown ?? false;
  /** Holds back what the token endpoint answers. */
  const hold = { until: Promise.resolve() };
  const answer = async (request: Request) => {
    if (request.url === `${issuer}/moved`) {
      return new Response(null, { status: 302, headers: { location: `${issuer}/jwks` } });
    }
    // Nobody but the chosen service is ever asked.
    expect(request.url.startsWith(service.issuer), request.url).toBe(true);
    const response = await service.fetch(request);
    if (request.url === `${service.issuer}/token`) await hold.until;
    return response;
  };
  // The server's own loops stay asleep: a year of them takes too long.
  const asleep: Clock.Clock = Object.assign(Object.create(clock), { sleep: () => Effect.never });
  const context = yield* Layer.build(
    layerCommons(
      options.isPlain ? undefined : { issuer, clientId, lasts: options.lasts ?? Duration.days(7) },
      answer,
      options.prepare ?? (() => Effect.void),
      options.database,
      options.origins ?? [origin],
      options.config,
    ),
  ).pipe(Effect.provideService(Clock.Clock, asleep));
  const web = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        CommonsSignIn.layerRoutes.pipe(Layer.provideMerge(Layer.succeedContext(context))),
        { disableLogger: true },
      ),
    ),
    ({ dispose }) => Effect.promise(dispose),
  );
  const send = (path: string, init: RequestInit = {}) =>
    Effect.promise(() =>
      web.handler(
        new Request(origin + path, {
          ...init,
          headers: { host: "commons.example.com", "x-forwarded-proto": "https", ...init.headers },
          redirect: "manual",
        }),
        Context.make(Clock.Clock, clock) as never,
      ),
    );
  const post = Effect.fnUntraced(function* (path: string, key: Key, body: unknown) {
    const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const dpop = key.sign({ method: "POST", url: origin + path, token: "", iat });
    const response = yield* send(path, {
      method: "POST",
      headers: { dpop },
      body: JSON.stringify(body),
    });
    const answer = yield* Effect.promise(() => response.json() as Promise<unknown>);
    return { status: response.status, answer };
  });

  const start = Effect.fnUntraced(function* (key: Key, callback = SIGN_IN_CALLBACK) {
    const { status, answer } = yield* post(MEMBER_SIGN_IN_START_PATH, key, { callback });
    expect(status, JSON.stringify(answer)).toBe(200);
    return yield* decodeStart(answer);
  });
  /** Opens an address on the commons as the person's browser does. */
  const open = Effect.fnUntraced(function* (path: string): Effect.fn.Return<Returned> {
    const response = yield* send(path);
    const location = response.headers.get("location");
    return {
      status: response.status,
      location: location === null ? undefined : new URL(location),
      headers: response.headers,
      text: yield* Effect.promise(() => response.text()),
    };
  });
  /** Signs in at the service, and comes back with what it gives. */
  const visit = Effect.fnUntraced(function* (url: string) {
    const response = yield* Effect.promise(() => service.fetch(new Request(url)));
    const back = new URL(response.headers.get("location") ?? "");
    const { location } = yield* open(back.pathname + back.search);
    return new URLSearchParams(location?.hash.slice(1));
  });
  const finish = Effect.fnUntraced(function* (
    key: Key,
    code: string,
    state: string,
    parts: object = {},
  ) {
    return (yield* post(MEMBER_SIGN_IN_FINISH_PATH, key, { code, state, ...parts })).answer;
  });
  /** The whole way, up to a pairing code or the reason there is none. */
  const signIn = Effect.fnUntraced(function* (key: Key, { inviteToken, prove }: SignInParts = {}) {
    const { url, state, attempt } = yield* start(key);
    const answer = yield* visit(url);
    expect(answer.get("state")).toBe(state);
    return yield* finish(key, answer.get("code") ?? "", state, {
      ...(inviteToken === undefined ? {} : { inviteToken }),
      ...(prove === undefined ? {} : { keyProof: yield* prove(attempt, key) }),
    });
  });

  const auth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
  const sessions = Context.get(context, SessionStore.SessionStore);
  const exchange = (code: string, key?: Key) =>
    auth.exchangeBootstrapCredentialForAccessToken(
      code,
      undefined,
      { deviceType: "desktop" },
      key && { proofKeyThumbprint: key.thumbprint, consumeProof: Effect.void },
    );
  const signInApp = Effect.fnUntraced(function* (key: Key, parts?: SignInParts) {
    const person = yield* decodePerson(yield* signIn(key, parts));
    const token = yield* exchange(person.pairingCredential, key);
    const session = yield* sessions.verify(token.access_token);
    return { ...person, token, sessionId: session.sessionId };
  });
  const proving = Effect.fnUntraced(function* (key: Key, token: string, path: string) {
    const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    return {
      authorization: `DPoP ${token}`,
      dpop: key.sign({ method: "GET", url: origin + path, token, iat }),
    };
  });
  /** Asks for something with an app's token. */
  const use = Effect.fnUntraced(function* (key: Key, token: string) {
    const path = "/api/orchestration/snapshot";
    return yield* auth.authenticateHttpRequest(requestWith(path, yield* proving(key, token, path)));
  });
  const multiplayer = Context.get(context, Multiplayer.Multiplayer);
  const invite = (email: string) =>
    multiplayer.run(owner, {
      type: "member.invite",
      name: "Alice",
      email: asEmail(email),
      keys: [],
      link: true,
    });
  const oauth = Context.get(context, McpOAuth.McpOAuth);
  /** Links a computer for someone, and answers with its token. */
  const link = Effect.fnUntraced(function* (caller: Parameters<typeof multiplayer.run>[0]) {
    const { token: code } = yield* multiplayer.run(caller, {
      type: "link.begin",
      environmentId: EnvironmentId.make("laptop"),
      label: "Laptop",
      access: "approval-required",
    });
    const redirectUri = "http://localhost/callback";
    const urls = { issuer: origin, resource: `${origin}/mcp` };
    const client = yield* oauth.register({
      client_name: "Laptop",
      redirect_uris: [redirectUri],
      software_id: MCP_PEER_LINK_SOFTWARE_ID,
    });
    const request = requestWith("/oauth/authorize");
    const approved = yield* oauth.approve({
      request,
      authorization: yield* oauth.validateAuthorization({
        urls,
        request: {
          response_type: "code",
          client_id: client.clientId,
          redirect_uri: redirectUri,
          code_challenge: "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c",
          code_challenge_method: "S256",
        },
      }),
      decision: { _tag: "pairing-code", code: code ?? "", access: "approval-required" },
    });
    return yield* oauth.exchangeCode({
      request,
      urls,
      token: {
        grant_type: "authorization_code",
        code: Redacted.make(new URL(approved).searchParams.get("code") ?? ""),
        redirect_uri: redirectUri,
        client_id: client.clientId,
        code_verifier: Redacted.make("a".repeat(43) + "-verifier-for-tests"),
      },
    });
  });
  return {
    service,
    hold,
    auth,
    sessions,
    store: Context.get(context, MultiplayerStore.MultiplayerStore),
    sql: Context.get(context, SqlClient.SqlClient),
    context,
    send,
    post,
    start,
    open,
    visit,
    finish,
    signIn,
    signInApp,
    exchange,
    use,
    multiplayer,
    invite,
    link,
    oauth,
    proving,
  };
});

const guestLinkRefusal = (context: Context.Context<GuestShareService.GuestShareService>) =>
  Context.get(context, GuestShareService.GuestShareService)
    .create({ threadId: ThreadId.make("thread:none") })
    .pipe(
      Effect.flip,
      Effect.map(({ reason }) => reason),
    );

it.effect("an invited email gets in once, and from then on the account does", () =>
  Effect.gen(function* () {
    const { service, signIn, signInApp, use, invite, multiplayer } = yield* makeCommons();
    const key = makeDpopKey();

    service.account = { sub: "stranger", email: "eve@example.com", email_verified: true };
    expect(yield* signIn(key)).toEqual({ reason: "not_invited" });
    service.account = { sub: "account-1" };
    expect(yield* signIn(key)).toEqual({ reason: "email_missing" });
    for (const email_verified of [undefined, false, "true", 1]) {
      service.account = { sub: "account-1", email: alice, email_verified };
      expect(yield* signIn(key)).toEqual({ reason: "email_unverified" });
    }

    service.account = { sub: "account-1", email: "Alice@Example.com", email_verified: true };
    const first = yield* signInApp(key);
    expect(first.memberName).toBe("Alice");
    // The invitation is spent, so whoever gets that address later is a stranger.
    service.account = { sub: "account-2", email: alice, email_verified: true };
    expect(yield* signIn(key)).toEqual({ reason: "not_invited" });

    service.account = { sub: "account-1", email: "alice@new.example.com", email_verified: true };
    expect((yield* signInApp(key)).memberId).toBe(first.memberId);
    service.account = { sub: "account-1" };
    const last = yield* signInApp(key);
    expect(last.memberId).toBe(first.memberId);
    yield* use(key, last.token.access_token);

    yield* multiplayer.run(owner, { type: "member.remove", memberId: first.memberId });
    yield* Effect.flip(use(key, last.token.access_token));
    service.account = { sub: "account-1", email: alice, email_verified: true };
    expect(yield* signIn(key)).toEqual({ reason: "not_invited" });
    expect(yield* invite(alice)).toEqual({});
    const again = yield* signInApp(key);
    expect(again.memberId).not.toBe(first.memberId);

    service.account = { sub: "account-3", email: "owner@example.com", email_verified: true };
    const ownerDevice = yield* signInApp(makeDpopKey());
    expect(ownerDevice.memberId).toBe(OWNER_MEMBER_ID);
    expect(ownerDevice.token.scope).toContain("access:write");
    expect(again.token.scope).not.toContain("access:write");
  }).pipe(Effect.scoped),
);

it.effect("a device stays signed in exactly as long as its sign-in lasts, used or not", () =>
  Effect.gen(function* () {
    const { auth, sessions, signIn, signInApp, use } = yield* makeCommons({
      lasts: Duration.days(365),
    });
    const key = makeDpopKey();
    const device = yield* signInApp(key);
    expect(device.token).toMatchObject({ expires_in: 3600, session_expires_in: 365 * 86400 });
    const open = yield* sessions.awaitInvalidation(device.sessionId).pipe(Effect.forkChild);
    const renew = (token: string) => auth.renewAccessToken(token, key.thumbprint, Effect.void);

    const browserKey = makeDpopKey();
    const { pairingCredential } = yield* decodePerson(yield* signIn(browserKey));
    const browser = yield* auth.createBrowserSession(
      pairingCredential,
      { deviceType: "desktop" },
      undefined,
      { thumbprint: browserKey.thumbprint, consume: Effect.void },
    );
    const useBrowser = auth.authenticateHttpRequest(
      requestWith("/api/orchestration/snapshot", {
        cookie: `${browser.cookieName ?? sessions.cookieName}=${browser.sessionToken}`,
      }),
    );

    // Longer than the 30 days for which an unused device stays paired elsewhere.
    yield* TestClock.adjust("200 days");
    const renewed = yield* renew(device.token.access_token);
    expect(renewed).toMatchObject({ expires_in: 3600, session_expires_in: 165 * 86400 });
    yield* use(key, renewed.access_token);
    yield* useBrowser;
    yield* TestClock.adjust(Duration.subtract(Duration.days(165), Duration.minutes(1)));
    const last = yield* renew(renewed.access_token);
    expect(last).toMatchObject({ expires_in: 60, session_expires_in: 60 });
    yield* use(key, last.access_token);
    expect(open.pollUnsafe()).toBeUndefined();

    yield* TestClock.adjust("1 minute");
    yield* Fiber.join(open);
    yield* Effect.flip(use(key, last.access_token));
    yield* Effect.flip(renew(last.access_token));
    yield* Effect.flip(useBrowser);
  }).pipe(Effect.scoped),
);

it.effect("a sign-in can last as long as its ID token, and never beyond the membership", () =>
  Effect.gen(function* () {
    const { service, multiplayer, signIn, signInApp } = yield* makeCommons({ lasts: "token" });
    service.tokenLastsMs = 90 * 60_000;
    const { token } = yield* signInApp(makeDpopKey());
    expect(token).toMatchObject({ expires_in: 3600, session_expires_in: 5400 });
    // Within the tolerance for clocks, but with nothing left to sign in for.
    service.tokenLastsMs = -30_000;
    expect(yield* signIn(makeDpopKey())).toEqual({ reason: "expired" });

    yield* multiplayer.run(owner, {
      type: "member.invite",
      name: "Bob",
      email: asEmail("bob@example.com"),
      keys: [],
      link: true,
      membershipExpiresAt: "1970-01-01T00:30:00.000Z",
    });
    service.tokenLastsMs = 90 * 60_000;
    service.account = { sub: "account-2", email: "bob@example.com", email_verified: true };
    const guest = yield* signInApp(makeDpopKey());
    expect(guest.token).toMatchObject({ expires_in: 1800, session_expires_in: 1800 });
  }).pipe(Effect.scoped),
);

it.effect("signing in early replaces the device's session and no other", () =>
  Effect.gen(function* () {
    const { sessions, signInApp, use } = yield* makeCommons();
    const phone = makeDpopKey();
    const mac = makeDpopKey();
    const first = yield* signInApp(phone);
    const other = yield* signInApp(mac);
    const open = yield* sessions.awaitInvalidation(first.sessionId).pipe(Effect.forkChild);
    yield* TestClock.adjust("30 minutes");
    const second = yield* signInApp(phone);
    yield* Fiber.join(open);
    yield* Effect.flip(use(phone, first.token.access_token));
    yield* use(phone, second.token.access_token);
    yield* use(mac, other.token.access_token);
    expect(second.token.session_expires_in).toBe(7 * 86400);
  }).pipe(Effect.scoped),
);

it.effect("a linked computer pauses with its person's last sign-in and goes on with the next", () =>
  Effect.gen(function* () {
    const { auth, sessions, signInApp, link, multiplayer } = yield* makeCommons({
      lasts: Duration.days(2),
    });
    const phone = makeDpopKey();
    const first = yield* signInApp(phone);
    const caller = { memberId: first.memberId, scopes: first.token.scope.split(" ") as never };
    const { access_token } = yield* link(caller);
    const useLink = auth.authenticateMcpClient(requestWith("/mcp", bearer(access_token), "POST"));
    const { sessionId } = yield* useLink;
    const open = yield* sessions.awaitInvalidation(sessionId).pipe(Effect.forkChild);

    // Another device's later sign-in keeps the open connection up.
    yield* TestClock.adjust("1 day");
    const mac = yield* signInApp(makeDpopKey());
    yield* TestClock.adjust("36 hours");
    expect(open.pollUnsafe()).toBeUndefined();
    yield* useLink;
    yield* auth.revokeSession(mac.sessionId);
    yield* Fiber.join(open);
    const paused = { credentialFailureReason: "commons_sign_in_required" };
    expect(yield* Effect.flip(useLink)).toMatchObject(paused);
    yield* Effect.flip(
      multiplayer.run(caller, {
        type: "link.begin",
        environmentId: EnvironmentId.make("laptop"),
        label: "Laptop",
        access: "approval-required",
      }),
    );

    yield* TestClock.adjust("20 days");
    yield* signInApp(phone);
    yield* useLink;
    const reopened = yield* sessions.awaitInvalidation(sessionId).pipe(Effect.forkChild);
    yield* TestClock.adjust("2 days");
    yield* Fiber.join(reopened);
    expect(yield* Effect.flip(useLink)).toMatchObject(paused);

    // Removing them ends the link for good, so it does not ask for a sign-in.
    yield* signInApp(phone);
    yield* useLink;
    yield* multiplayer.run(owner, { type: "member.remove", memberId: first.memberId });
    expect(yield* Effect.flip(useLink)).not.toMatchObject(paused);
  }).pipe(Effect.scoped),
);

it.effect(
  "a pairing made on the machine lets its owner in for a day, and keeps no link going",
  () =>
    Effect.gen(function* () {
      const { auth, context, exchange, use, link } = yield* makeCommons();
      const issued = yield* auth.createPairingLink({ subject: "one-time-token" });
      yield* admitRecovery(issued).pipe(Effect.provideContext(context));
      const key = makeDpopKey();
      yield* TestClock.adjust("1 minute");
      const { access_token, session_expires_in } = yield* exchange(issued.credential, key);
      expect(session_expires_in).toBe(86400 - 60);
      yield* use(key, access_token);
      expect(yield* Effect.flip(link(owner))).toMatchObject({ _tag: "MultiplayerError" });
      yield* TestClock.adjust("23 hours");
      const renewed = yield* auth.renewAccessToken(access_token, key.thumbprint, Effect.void);
      yield* use(key, renewed.access_token);
      yield* TestClock.adjust("1 hour");
      yield* Effect.flip(use(key, renewed.access_token));
      yield* Effect.flip(auth.renewAccessToken(renewed.access_token, key.thumbprint, Effect.void));
    }).pipe(Effect.scoped),
);

it.effect("nothing else opens it, and a refused code is not spent", () =>
  Effect.gen(function* () {
    const commons = yield* makeCommons();
    const { auth, context, multiplayer, sessions, sql, signInApp, exchange, use } = commons;
    const key = makeDpopKey();
    const person = yield* signInApp(key);
    const subject = MultiplayerStore.memberSubject(person.memberId);

    // Codes: made with `t3 auth` or by an older server, for a person, for the owner, by T3 Connect,
    // at start, for an app's approval, and by the desktop app.
    const codes = yield* Effect.all([
      auth.createPairingLink(),
      auth.createPairingLink({ subject }),
      auth.createPairingLink({ subject: MultiplayerStore.memberSubject(OWNER_MEMBER_ID) }),
      auth.createPairingLink({ subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT }),
      auth.createPairingLink({ purpose: "startup" }),
      auth.createPairingLink({ mcpApproval: "auto" }),
      auth.createPairingLink({ proofKeyThumbprint: key.thumbprint }),
    ]);
    const spent = sql`SELECT credential FROM auth_pairing_links WHERE consumed_at IS NOT NULL`;
    const before = yield* spent;
    for (const { credential } of [...codes, { credential: "z3m_unknown" }]) {
      yield* Effect.flip(exchange(credential, key));
      yield* Effect.flip(exchange(credential));
      yield* Effect.flip(auth.createBrowserSession(credential, { deviceType: "desktop" }));
    }
    expect(yield* spent).toEqual(before);
    for (const refused of [
      auth.issuePairingCredential(),
      auth.issueConnectCredential({ proofKeyThumbprint: key.thumbprint, requireApproval: false }),
    ])
      expect((yield* Effect.flip(refused))._tag).toBe("ManagedPolicyRefusedError");

    // Sessions: from `t3 auth` or an older server, T3 Connect's and the desktop app's.
    for (const other of [
      undefined,
      "one-time-token",
      EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
      "desktop-bootstrap",
    ]) {
      const { token, sessionId } = yield* auth.issueSession(
        other === undefined ? {} : { subject: other },
      );
      const path = "/api/orchestration/snapshot";
      yield* Effect.flip(auth.authenticateHttpRequest(requestWith(path, bearer(token))));
      const { ticket } = yield* auth.issueWebSocketTicket({ sessionId });
      const upgrade = requestWith(`/ws?wsTicket=${encodeURIComponent(Redacted.value(ticket))}`);
      yield* Effect.flip(auth.authenticateWebSocketUpgrade(upgrade, "rpc"));
      expect(
        (yield* auth.getSessionState(requestWith("/api/auth/session", bearer(token))))
          .authenticated,
      ).toBe(false);
    }
    const unlisted = yield* auth.issueMcpClientSession({
      label: "Laptop",
      access: "auto",
      peerLink: true,
      client: { deviceType: "bot" },
    });
    yield* Effect.flip(
      auth.authenticateMcpClient(requestWith("/mcp", bearer(unlisted.token), "POST")),
    );
    // A device whose row in the list is gone is one of these too, however good its token is.
    yield* use(key, person.token.access_token);
    yield* sql`DELETE FROM shared_sign_in_sessions WHERE session_id = ${person.sessionId}`;
    yield* Effect.flip(use(key, person.token.access_token));
    yield* Effect.flip(
      auth.renewAccessToken(person.token.access_token, key.thumbprint, Effect.void),
    );

    // What `t3` makes to talk to its own server.
    const host = yield* auth.issueSession({ ttl: Duration.minutes(5) });
    yield* admitHostSession(host.sessionId).pipe(Effect.provideContext(context));
    yield* auth.authenticateHttpRequest(requestWith("/api/x", bearer(host.token)));
    expect((yield* sessions.verify(host.token)).sessionId).toBe(host.sessionId);

    // Z3's own ways to join, and links for guests.
    const enrollment = Context.get(context, Enrollment.Enrollment);
    const challenge = yield* enrollment.challenge();
    expect(challenge).toMatchObject({ ownSignIn: true, methods: ["email"] });
    yield* Effect.flip(
      enrollment.enroll(
        { challengeToken: challenge.challengeToken },
        { thumbprint: key.thumbprint, consume: Effect.void },
        new URL(origin),
      ),
    );
    const invitation = { type: "member.invite", name: "Bob", link: true } as const;
    for (const action of [
      { type: "member.add", name: "Bob" },
      { ...invitation, email: null, keys: [] },
      { ...invitation, email: alice, keys: [`key:es384:${"k".repeat(64)}`] },
      { type: "thread.invite", threadId: "thread:1", name: "Bob", email: "bob@example.com" },
    ]) {
      yield* Effect.flip(multiplayer.run(owner, action as MultiplayerAction));
    }
    yield* sql`INSERT INTO shared_thread_people (person_id, email, name) VALUES ('ida', ${alice}, 'Ida')`;
    yield* sql`
      INSERT INTO shared_thread_invites (invite_id, person_id, thread_id, created_at)
      VALUES (${inviteId}, 'ida', 'thread:1', '')`;
    expect(yield* commons.signIn(key, { inviteToken: threadInviteToken(inviteId) })).toEqual({
      reason: "link_invalid",
    });
    expect(yield* multiplayer.run(owner, { type: "device.link" })).toEqual({ token: "z3m_auto" });
    expect(yield* guestLinkRefusal(context)).toBe("disabled");
  }).pipe(Effect.scoped),
);

it.effect("only the key that started a sign-in finishes it, once and in time", () =>
  Effect.gen(function* () {
    const { service, start, visit, finish, open, sql } = yield* makeCommons();
    const key = makeDpopKey();
    const attempt = yield* start(key);
    const asked = new URL(attempt.url);
    expect(asked.origin + asked.pathname).toBe(`${issuer}/authorize`);
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      response_type: "code",
      client_id: clientId,
      redirect_uri: `${origin}${COMMONS_SIGN_IN_PATH}`,
      scope: "openid email",
      state: attempt.state,
      code_challenge_method: "S256",
    });
    const code = (yield* visit(attempt.url)).get("code") ?? "";
    // Someone else who is sent a started sign-in, and one who changed the state.
    expect(yield* finish(makeDpopKey(), code, attempt.state)).toEqual({ reason: "invalid" });
    expect(yield* finish(key, code, `${attempt.state}x`)).toEqual({ reason: "invalid" });
    expect(service.requests).not.toContain("/token");
    // Two at once: the code of one does not finish the other.
    const second = yield* start(key);
    expect(yield* finish(key, code, second.state)).toEqual({ reason: "expired" });
    const third = yield* start(key);
    const thirdCode = (yield* visit(third.url)).get("code") ?? "";
    expect(yield* finish(key, thirdCode, third.state)).toMatchObject({ memberName: "Alice" });
    // Even a service that would take its code twice.
    yield* sql`DELETE FROM auth_pairing_links`;
    const again = (yield* visit(third.url)).get("code") ?? "";
    expect(yield* finish(key, again, third.state)).toEqual({ reason: "expired" });
    expect(yield* sql`SELECT 1 FROM auth_pairing_links`).toEqual([]);

    const late = yield* start(key);
    const lateCode = (yield* visit(late.url)).get("code") ?? "";
    yield* TestClock.adjust("5 minutes");
    expect(yield* finish(key, lateCode, late.state)).toEqual({ reason: "expired" });
    const query = new URLSearchParams({ code: "c", state: late.state });
    expect((yield* open(`${COMMONS_SIGN_IN_PATH}?${query}`)).location).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("another commons cannot pass on a sign-in here to get in as its own people", () =>
  Effect.gen(function* () {
    const { send, start, visit, finish } = yield* makeCommons();
    // The app asks through promises, which this fiber keeps.
    const jobs = yield* Queue.unbounded<Effect.Effect<void>>();
    const run = <A, E>(work: Effect.Effect<A, E>) =>
      new Promise<A>((resolve) => {
        Queue.offerUnsafe(jobs, Effect.orDie(Effect.map(work, resolve)));
      });
    yield* Effect.forkScoped(Effect.forever(Effect.flatten(Queue.take(jobs))));
    const person = makeDpopKey();
    const attacker = makeDpopKey();
    let returned = new URLSearchParams();
    const appWith = (fetch: MemberDevice["Service"]["fetch"]): MemberDevice["Service"] => ({
      callback: SIGN_IN_CALLBACK,
      identity: async () => expect.unreachable("A lasting key was used"),
      ask: async () => true,
      attest: async (url) => {
        returned = await run(visit(url));
        return `${SIGN_IN_CALLBACK}#${returned}`;
      },
      fetch,
    });
    const join = (baseUrl: string, fetch: MemberDevice["Service"]["fetch"]) =>
      enrollMember({
        baseUrl,
        code: "z3m_auto",
        device: appWith(fetch),
        signer: {
          thumbprint: Effect.succeed(person.thumbprint),
          createProof: Effect.fnUntraced(function* ({ method, url }) {
            const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
            return person.sign({ method, url, token: "", iat });
          }),
        },
      });
    const challenge = (environmentId: string) =>
      Response.json({
        environmentId,
        nonce: "nonce",
        methods: [],
        keyAlgorithms: [],
        challengeToken: "signed",
        ownSignIn: true,
      });

    // The app itself, at the commons it means to join.
    const joined = yield* join(origin, async (input, init) => {
      const { pathname } = new URL(String(input));
      return pathname.endsWith("/challenge") ? challenge("here") : run(send(pathname, init));
    });
    expect(joined.memberName).toBe("Alice");

    // One that starts the sign-in here with its own key and claims to be this commons.
    const received: Array<{ readonly path: string; readonly text: string }> = [];
    const attempt = yield* Effect.exit(
      join("https://evil.example", async (input, init) => {
        const path = new URL(String(input)).pathname;
        received.push({ path, text: JSON.stringify([init?.headers, init?.body]) });
        if (path.endsWith("/challenge")) return challenge("here");
        if (path === MEMBER_SIGN_IN_START_PATH) return Response.json(await run(start(attacker)));
        const { code, state } = decodeFinish(String(init?.body));
        return Response.json(await run(finish(attacker, code, state)));
      }),
    );
    const code = returned.get("code") ?? "";
    expect(code).not.toBe("");
    expect(received.map(({ path }) => path)).toEqual([
      "/api/auth/member/challenge",
      MEMBER_SIGN_IN_START_PATH,
    ]);
    expect(received.filter(({ text }) => text.includes(code))).toEqual([]);
    expect(attempt).toMatchObject({ _tag: "Failure" });
    // What it was after: with the code it would have been in.
    expect(yield* finish(attacker, code, returned.get("state") ?? "")).toMatchObject({
      memberName: "Alice",
    });

    // One that passes everything on as it is, to sit between the two from then on.
    const passedOn = yield* Effect.exit(
      join("https://evil.example", async (input, init) => {
        const { pathname } = new URL(String(input));
        if (pathname.endsWith("/challenge")) return challenge("here");
        const headers = { ...(init?.headers as Record<string, string>), host: "evil.example" };
        return run(send(pathname, { ...init, headers }));
      }),
    );
    expect(Exit.isFailure(passedOn) && Cause.squash(passedOn.cause)).toMatchObject({
      reason: "wrong_address",
    });
  }).pipe(Effect.scoped),
);

it.effect("a key alone lets someone in only at an address of this commons", () =>
  Effect.gen(function* () {
    const { context, multiplayer, service, signIn } = yield* makeCommons({ isPlain: true });
    const key = yield* makeMemberKey();
    const device = makeDpopKey();
    yield* multiplayer.run(owner, {
      type: "member.invite",
      name: "Kay",
      email: null,
      keys: [key.id],
      link: false,
    });
    const { challenge, enroll } = Context.get(context, Enrollment.Enrollment);
    const joinAt = Effect.fnUntraced(function* (
      address: string,
      by: typeof key,
      inviteToken?: string,
    ) {
      const { challengeToken, nonce } = yield* challenge();
      const keyProof = yield* by.proveTo(context)(nonce, device);
      const proof = { thumbprint: device.thumbprint, consume: Effect.void };
      const invited = inviteToken === undefined ? {} : { inviteToken };
      return yield* enroll({ challengeToken, keyProof, ...invited }, proof, new URL(address));
    });
    for (const address of [
      "https://evil.example",
      "http://commons.example.com",
      "https://evil.tail1.ts.net:8443",
      "https://evil.tail1.ts.net.",
      "https://evil.tail1.ts.net..",
    ]) {
      yield* Effect.flip(joinAt(address, key));
    }
    for (const address of [origin, "http://100.64.0.7:3773", "http://box.tail1.ts.net:3773"]) {
      expect((yield* joinAt(address, key)).memberName).toBe("Kay");
    }

    // With someone else's link it would become theirs, and Lee could not sign in any more.
    const lees = yield* makeMemberKey();
    yield* multiplayer.run(owner, {
      type: "member.invite",
      name: "Lee",
      email: asEmail("lee@example.com"),
      keys: [lees.id],
      link: false,
    });
    const { token } = yield* multiplayer.run(owner, {
      type: "member.invite",
      name: "Mallory",
      email: null,
      keys: [],
      link: true,
    });
    expect((yield* joinAt("https://evil.example", lees, token)).memberName).toBe("Mallory");
    service.account = { email: "lee@example.com", email_verified: true };
    expect(yield* signIn(device, { prove: lees.proveTo(context) })).toMatchObject({
      memberName: "Lee",
    });
  }).pipe(Effect.scoped),
);

it.effect("the return address passes on only what belongs to a sign-in started here", () =>
  Effect.gen(function* () {
    const { start, open, post } = yield* makeCommons();
    const key = makeDpopKey();
    const app = yield* start(key, "another-app://attest");
    const browser = yield* start(key, `${origin}/pair`);
    const comeBack = (params: Record<string, string>) =>
      open(`${COMMONS_SIGN_IN_PATH}?${new URLSearchParams(params)}`);

    const returned = yield* comeBack({ code: "c&d=e", state: app.state, iss: issuer, extra: "x" });
    expect(returned.location?.href.split("#")[0]).toBe("another-app://attest");
    expect(Object.fromEntries(new URLSearchParams(returned.location?.hash.slice(1)))).toEqual({
      code: "c&d=e",
      state: app.state,
      key: key.thumbprint,
    });
    expect(returned.headers.get("cache-control")).toBe("no-store");
    expect(returned.headers.get("referrer-policy")).toBe("no-referrer");

    const denied = yield* comeBack({
      error: "access_denied",
      error_description: "Call this number",
      code: "c",
      state: browser.state,
    });
    expect(denied.location?.href).toBe(
      `${origin}/pair#${new URLSearchParams({ error: "access_denied", state: browser.state, key: key.thumbprint })}`,
    );
    const odd = yield* comeBack({ error: "<b>Call us</b>", state: app.state });
    expect(new URLSearchParams(odd.location?.hash.slice(1)).get("error")).toBe("server_error");

    const [payload, signature] = app.state.split(".");
    for (const state of [
      "",
      "x",
      `${payload}.`,
      `${payload}.${signature}.x`,
      `${browser.state.split(".")[0]}.${signature}`,
    ]) {
      const page = yield* comeBack({ code: "c", error_description: "Call this number", state });
      expect(page).toMatchObject({ status: 400, location: undefined });
      expect(page.text).not.toContain("Call");
    }

    for (const callback of [
      origin,
      `${origin}/`,
      `${origin}/pair/`,
      `${origin}/pair?next=1`,
      `${origin}/pair#x`,
      `${origin}/join`,
      `${origin}:8443/pair`,
      "http://commons.example.com/pair",
      "https://commons.example.com.evil.example/pair",
      "https://me@commons.example.com/pair",
      "https://evil.example/pair",
      "https://evil.example",
      "https://attest",
      "javascript://attest",
      "another-app://attest/",
      "another-app://attest?x=1",
      "another-app://attest#x",
      "another-app://pair",
      "ANOTHER-APP://attest",
      "/pair",
    ]) {
      expect(yield* post(MEMBER_SIGN_IN_START_PATH, key, { callback }), callback).toEqual({
        status: 403,
        answer: { reason: "wrong_address" },
      });
    }
  }).pipe(Effect.scoped),
);

it.effect("an ID token must be from this service, for this commons and for this sign-in", () =>
  Effect.gen(function* () {
    const { service, signIn, sql } = yield* makeCommons();
    const key = makeDpopKey();
    const unforged = service.forge;
    type Token = Parameters<typeof unforged>[0];
    const claims = (change: Record<string, unknown>) => (token: Token) => ({
      ...token,
      claims: { ...token.claims, ...change },
    });
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const own = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const refused: Record<string, typeof unforged> = {
      "another issuer": claims({ iss: "https://other.example.com" }),
      "the issuer with a slash": claims({ iss: `${issuer}/` }),
      "another audience": claims({ aud: "other" }),
      "several audiences": claims({ aud: [clientId, "other"] }),
      "no audience": claims({ aud: undefined }),
      "another client": claims({ azp: "other" }),
      "no subject": claims({ sub: undefined }),
      "an empty subject": claims({ sub: "" }),
      "another nonce": claims({ nonce: "other" }),
      "no nonce": claims({ nonce: undefined }),
      "a past end": claims({ exp: now - 61 }),
      "no end": claims({ exp: undefined }),
      "a future start": claims({ nbf: now + 61 }),
      "a future issue": claims({ iat: now + 61 }),
      "no issue": claims({ iat: undefined }),
      "another key": (token) => ({ ...token, key: own.privateKey }),
      "an unknown key": (token) => ({ ...token, header: { ...token.header, kid: "other" } }),
      "no signature": (token) => ({ ...token, header: { typ: "JWT", alg: "none" } }),
      "a shared secret": (token) => ({ ...token, header: { ...token.header, alg: "HS256" } }),
    };
    for (const [what, forge] of Object.entries(refused)) {
      service.forge = forge;
      expect(yield* signIn(key), what).toEqual({ reason: "unavailable" });
    }
    expect(yield* sql`SELECT 1 FROM auth_pairing_links`).toEqual([]);

    // Clocks may differ by a minute, and a service may have changed its key since.
    service.forge = claims({ iat: now + 59, nbf: now + 59, exp: now - 59, aud: [clientId] });
    expect(yield* signIn(key)).toMatchObject({ memberName: "Alice" });
    service.forge = unforged;
    service.rotateKey();
    const before = service.requests.filter((path) => path === "/jwks").length;
    expect(yield* signIn(key)).toMatchObject({ memberName: "Alice" });
    expect(service.requests.filter((path) => path === "/jwks").length).toBe(before + 1);
  }).pipe(Effect.scoped),
);

it.effect("a client secret goes to the service the way it asks for", () =>
  Effect.gen(function* () {
    const clientSecret = "a:b+c d%";
    const input = { redirectUri: `${origin}${COMMONS_SIGN_IN_PATH}`, nonce: "nonce" };
    for (const token_endpoint_auth_methods_supported of [undefined, ["client_secret_post"]]) {
      const service = makeFakeAuthorizer({ issuer, clientId, clientSecret, now: () => 0 });
      if (token_endpoint_auth_methods_supported) {
        service.discovery = { token_endpoint_auth_methods_supported };
      }
      const redeemWith = Effect.fnUntraced(
        function* (secret: string | undefined) {
          const authorizer = yield* makeAuthorizer({ issuer, clientId }, secret);
          const url = yield* authorizer.authorizationUrl({
            ...input,
            state: "state",
            challenge: "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c",
          });
          const back = yield* Effect.promise(() => service.fetch(new Request(url)));
          return yield* authorizer.redeem({
            ...input,
            code: new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "",
            verifier: "a".repeat(43) + "-verifier-for-tests",
          });
        },
        Effect.provide(layerHttp(service.fetch)),
      );
      expect(yield* redeemWith(clientSecret)).toMatchObject({ subject: "account-1" });
      for (const wrong of [undefined, "other"]) {
        const refused = yield* Effect.flip(redeemWith(wrong));
        expect(refused.message).toContain("invalid_client");
        expect(refused.message).not.toContain("other");
      }
    }
  }).pipe(Effect.scoped),
);

it.effect("a service that is out or misbehaves lets nobody in and breaks nothing", () =>
  Effect.gen(function* () {
    const { service, post, start, signIn, signInApp, use } = yield* makeCommons();
    const key = makeDpopKey();
    const device = yield* signInApp(key);
    yield* TestClock.adjust("11 minutes");
    service.isDown = true;
    yield* use(key, device.token.access_token);
    expect(yield* post(MEMBER_SIGN_IN_START_PATH, key, { callback: SIGN_IN_CALLBACK })).toEqual({
      status: 403,
      answer: { reason: "unavailable" },
    });
    service.isDown = false;
    yield* use(key, device.token.access_token);
    // It is not asked again by everyone who tries in the next seconds.
    const asked = service.requests.length;
    expect(yield* post(MEMBER_SIGN_IN_START_PATH, key, { callback: SIGN_IN_CALLBACK })).toEqual({
      status: 403,
      answer: { reason: "unavailable" },
    });
    expect(service.requests).toHaveLength(asked);
    yield* TestClock.adjust("5 seconds");
    yield* Effect.all([start(key), start(key), start(key)], { concurrency: "unbounded" });
    expect(service.requests).toHaveLength(asked + 1);
    expect(yield* signIn(key)).toMatchObject({ memberName: "Alice" });
  }).pipe(Effect.scoped),
);

it.effect("the service's keys come from the address it names, and from nowhere that sends to", () =>
  Effect.gen(function* () {
    const { service, signIn } = yield* makeCommons();
    service.discovery = { jwks_uri: `${issuer}/moved` };
    expect(yield* signIn(makeDpopKey())).toEqual({ reason: "unavailable" });
    expect(service.requests).toContain("/token");
    expect(service.requests).not.toContain("/jwks");
  }).pipe(Effect.scoped),
);

it.effect("made-up codes leave nothing on disk and keep nobody out", () =>
  Effect.gen(function* () {
    const { context, service, hold, start, visit, finish, signIn } = yield* makeCommons();
    const fs = Context.get(context, FileSystem.FileSystem);
    const { secretsDir } = Context.get(context, ServerConfig.ServerConfig);
    const files = Effect.map(fs.readDirectory(secretsDir), (names) => names.length);
    const redeemed = () => service.requests.filter((path) => path === "/token").length;
    const key = makeDpopKey();
    const before = yield* files;

    // One code for each attempt, right or wrong.
    const attempt = yield* start(key);
    for (let count = 0; count < 5; count += 1) {
      expect(yield* finish(key, "made-up", attempt.state)).toEqual({ reason: "expired" });
    }
    expect(redeemed()).toBe(1);

    // A few at once. Whoever finds no room in time is told to try again later.
    const release = Promise.withResolvers<void>();
    hold.until = release.promise;
    // Also when this test fails, or the server would wait for its requests forever.
    yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
    const wait = TestClock.adjust("100 millis");
    const attempts = yield* Effect.replicateEffect(start(key), 9);
    const waiting = yield* Effect.forEach(attempts.slice(1), ({ state }) =>
      Effect.forkChild(finish(key, "made-up", state)),
    );
    yield* Effect.repeat(wait, { until: () => redeemed() === 9, times: 40 });
    const late = yield* Effect.forkChild(finish(key, "made-up", attempts[0]?.state ?? ""));
    yield* TestClock.adjust("4 seconds");
    expect(late.pollUnsafe()).toBeUndefined();
    yield* Effect.repeat(wait, { until: () => late.pollUnsafe() !== undefined, times: 20 });
    expect(yield* Fiber.join(late)).toEqual({ reason: "unavailable" });
    release.resolve();
    for (const fiber of waiting) expect(yield* Fiber.join(fiber)).toEqual({ reason: "expired" });
    expect(redeemed()).toBe(9);
    expect(yield* files).toBe(before);
    // Waiting in vain did not spend the attempt.
    const code = (yield* visit(attempts[0]?.url ?? "")).get("code") ?? "";
    expect(yield* finish(key, code, attempts[0]?.state ?? "")).toMatchObject({
      memberName: "Alice",
    });

    expect(yield* signIn(key)).toMatchObject({ memberName: "Alice" });
    expect(yield* files).toBe(before + 2);
  }).pipe(Effect.scoped),
);

it.effect("starting again with the same people invites no old address", () =>
  Effect.gen(function* () {
    const { service, signIn, signInApp, multiplayer, invite, sql } = yield* makeCommons();
    const key = makeDpopKey();
    const people = sql`SELECT id FROM shared_members`;
    const startAgain = (...allowed: ReadonlyArray<readonly [name: string, email: string]>) =>
      sql.withTransaction(
        provision(
          sql,
          [],
          allowed.map(([name, email]) => ({ name, email: asEmail(email), keys: [] })),
          "owner@example.com",
        ),
      );
    const emailOf = (id: MemberId) =>
      Effect.map(multiplayer.people(owner), ({ members }) =>
        members.flatMap((member) => (member.id === id ? [member.email] : [])),
      );
    const as = (sub: string, email: string) => {
      service.account = { sub, email, email_verified: true };
    };
    as("the owner", "owner@example.com");
    yield* signInApp(key);
    as("the owner", "owner@new.example.com");
    yield* signInApp(key);
    as("account-1", alice);
    const { memberId } = yield* signInApp(key);
    as("account-1", "alice@new.example.com");
    yield* signInApp(key);
    expect(yield* emailOf(memberId)).toEqual(["alice@new.example.com"]);
    expect(yield* emailOf(OWNER_MEMBER_ID)).toEqual(["owner@new.example.com"]);

    const before = yield* people;
    const expectNobodyNew = Effect.gen(function* () {
      yield* startAgain(["Alice", alice]);
      yield* startAgain(["Someone", alice], ["Other", "alice@new.example.com"]);
      expect(yield* people).toEqual(before);
      for (const email of [alice, "alice@new.example.com", "owner@example.com"]) {
        as("a stranger", email);
        expect(yield* signIn(key)).toEqual({ reason: "not_invited" });
      }
    });
    yield* expectNobodyNew;
    expect(yield* Effect.flip(invite("alice@new.example.com"))).toMatchObject({
      detail: "alice@new.example.com is already here as Alice.",
    });
    yield* multiplayer.run(owner, { type: "member.remove", memberId });
    yield* expectNobodyNew;
    // What the owner decides there still counts.
    yield* multiplayer.run(owner, {
      type: "member.invite",
      name: "Bob",
      email: alice,
      keys: [],
      link: false,
    });
    as("a stranger", alice);
    expect(yield* signIn(key)).toMatchObject({ memberName: "Bob" });
  }).pipe(Effect.scoped),
);

it.effect("an email that nobody can be invited with counts as none", () =>
  Effect.gen(function* () {
    const { service, signIn, signInApp, multiplayer, invite } = yield* makeCommons();
    const key = makeDpopKey();
    yield* invite("mike@example.com");
    const odd = [
      // The Kelvin sign, whose lower case is an ordinary k.
      "mi\u212Ae@example.com",
      "Alice <alice@example.com>",
      "alice@example.com, eve@example.com",
      `${"a".repeat(250)}@example.com`,
      "alice",
      "ali\u200bce@example.com",
      "alice@example.com\u202e",
      "alice@example.com\u0000",
      7,
    ];
    for (const email of odd) {
      service.account = { sub: "account-9", email, email_verified: true };
      expect(yield* signIn(key), String(email)).toEqual({ reason: "email_missing" });
    }
    service.account = { sub: "account-1", email: alice, email_verified: true };
    const { memberId } = yield* signInApp(key);
    for (const email of odd) {
      service.account = { sub: "account-1", email, email_verified: true };
      expect((yield* signInApp(key)).memberId).toBe(memberId);
    }
    const { members } = yield* multiplayer.people(owner);
    expect(members.find(({ id }) => id === memberId)?.email).toBe(alice);
  }).pipe(Effect.scoped),
);

/** Someone's lasting key, and how it signs for a sign-in. */
const makeMemberKey = Effect.fnUntraced(function* () {
  const random = () => crypto.getRandomValues(new Uint8Array(32));
  const identity = yield* Effect.promise(
    secureMemberIdentity({
      read: async () => Buffer.from(random()).toString("base64url"),
      write: async () => {},
      random,
    }),
  );
  return {
    id: identity.id,
    /** For a sign-in to this commons. */
    proveTo: (context: Context.Context<Enrollment.Enrollment>) => (nonce: string, device: Key) =>
      Effect.gen(function* () {
        const { environmentId } = yield* Effect.orDie(
          Context.get(context, Enrollment.Enrollment).challenge(),
        );
        return yield* Effect.promise(() =>
          identity.sign({ environmentId, nonce, dpopJkt: device.thumbprint }),
        );
      }),
  };
});

it.effect("an ordinary commons signs people in at Z3's service, beside links and keys", () =>
  Effect.gen(function* () {
    const plain = "http://box.example.com:3773";
    const second = "https://second.example.com";
    const commons = yield* makeCommons({ isPlain: true, origins: [plain, origin, second] });
    const { auth, context, exchange, post, service, signIn, signInApp, sql, start, use } = commons;
    expect(commons.store.isClosed()).toBe(false);
    const asked = yield* Context.get(context, Enrollment.Enrollment).challenge();
    expect(asked).toMatchObject({ methods: ["key", "email"] });
    expect(asked).not.toHaveProperty("ownSignIn");

    const key = makeDpopKey();
    // A browser may start at any https address, and the service only ever knows the first.
    const { url } = yield* start(key, `${second}/pair`);
    expect(Object.fromEntries(new URL(url).searchParams)).toMatchObject({
      client_id: origin,
      redirect_uri: `${origin}${COMMONS_SIGN_IN_PATH}`,
    });
    expect(yield* post(MEMBER_SIGN_IN_START_PATH, key, { callback: `${plain}/pair` })).toEqual({
      status: 403,
      answer: { reason: "wrong_address" },
    });

    const device = yield* signInApp(key);
    expect(device.memberName).toBe("Alice");
    expect(device.token).not.toHaveProperty("session_expires_in");
    yield* use(key, device.token.access_token);
    expect(
      yield* sql`SELECT verified_email_sub AS sub FROM shared_grants
        WHERE member_id = ${device.memberId}`,
    ).toEqual([{ sub: z3Subject(alice) }]);
    service.account = { email: "eve@example.com", email_verified: true };
    expect(yield* signIn(key)).toEqual({ reason: "not_invited" });

    const before = service.requests.length;
    const { credential } = yield* auth.issuePairingCredential();
    const { access_token } = yield* exchange(credential);
    yield* auth.authenticateHttpRequest(requestWith("/api/x", bearer(access_token)));
    expect(yield* guestLinkRefusal(context)).not.toBe("disabled");
    expect(service.requests).toHaveLength(before);
  }).pipe(Effect.scoped),
);

it.effect("asks for everything a membership requires each time, and a link names the person", () =>
  Effect.gen(function* () {
    const commons = yield* makeCommons({ isPlain: true });
    const { context, multiplayer, service, signIn } = commons;
    const key = makeDpopKey();
    const as = (email: string) => {
      service.account = { email, email_verified: true };
    };
    const inviteWith = Effect.fnUntraced(function* (
      name: string,
      email: string | null,
      keys: ReadonlyArray<string>,
    ) {
      const { token = "" } = yield* multiplayer.run(owner, {
        type: "member.invite",
        name,
        email: email === null ? null : asEmail(email),
        keys,
        link: true,
      });
      return token;
    });
    const { memberId: aliceId } = yield* decodePerson(yield* signIn(key));
    const bobs = yield* makeMemberKey();
    const others = yield* makeMemberKey();
    const inviteToken = yield* inviteWith("Bob", "bob@example.com", [bobs.id]);

    as("bob@example.com");
    expect(yield* signIn(key)).toEqual({ reason: "not_invited" });
    expect(yield* signIn(key, { inviteToken })).toEqual({ reason: "key_required" });
    const wrong = { inviteToken, prove: others.proveTo(context) };
    expect(yield* signIn(key, wrong)).toEqual({ reason: "key_required" });
    const replayed = { inviteToken, prove: () => bobs.proveTo(context)("another attempt", key) };
    expect(yield* signIn(key, replayed)).toEqual({ reason: "invalid" });
    // Alice has an account here, and Eve none. The link is for neither.
    for (const email of [alice, "eve@example.com"]) {
      as(email);
      expect(yield* signIn(key, { inviteToken, prove: bobs.proveTo(context) }), email).toEqual({
        reason: "other_person",
      });
    }
    // None of that spent it.
    as("bob@example.com");
    const bob = yield* decodePerson(
      yield* signIn(key, { inviteToken, prove: bobs.proveTo(context) }),
    );
    expect(bob.memberName).toBe("Bob");
    expect(yield* signIn(key, { inviteToken, prove: bobs.proveTo(context) })).toEqual({
      reason: "link_invalid",
    });
    // The account is known by now, and is not enough.
    expect(yield* signIn(key)).toEqual({ reason: "key_required" });
    expect(yield* signIn(key, { prove: others.proveTo(context) })).toEqual({
      reason: "key_required",
    });
    expect(yield* signIn(key, { prove: bobs.proveTo(context) })).toMatchObject({
      memberId: bob.memberId,
    });
    as(alice);
    expect(yield* signIn(key, { prove: bobs.proveTo(context) })).toEqual({
      reason: "other_person",
    });
    expect(yield* signIn(key)).toMatchObject({ memberId: aliceId });

    // A link for whoever opens it still makes nobody here a second person.
    const open = { inviteToken: yield* inviteWith("Kim", null, []) };
    expect(yield* signIn(key, open)).toEqual({ reason: "other_person" });
    as("kim@example.com");
    const kim = yield* decodePerson(yield* signIn(key, open));
    expect(kim.memberName).toBe("Kim");
    expect(yield* signIn(key)).toMatchObject({ memberId: kim.memberId });
  }).pipe(Effect.scoped),
);

it.effect("without a service, or with one that is out, links and keys go on", () =>
  Effect.gen(function* () {
    for (const config of [
      { T3CODE_BETA_PASS_ISSUER: "" },
      { T3CODE_BETA_PASS_ISSUER: "http://auth.example.com" },
    ]) {
      const commons = yield* makeCommons({ isPlain: true, config });
      expect((yield* commons.open(COMMONS_SIGN_IN_PATH)).status).toBe(404);
      const { challenge } = Context.get(commons.context, Enrollment.Enrollment);
      expect((yield* challenge()).methods).toEqual(["key"]);
      yield* commons.exchange((yield* commons.auth.issuePairingCredential()).credential);
    }
    const commons = yield* makeCommons({ isPlain: true, isDown: true });
    yield* commons.exchange((yield* commons.auth.issuePairingCredential()).credential);
    const key = makeDpopKey();
    expect(
      (yield* commons.post(MEMBER_SIGN_IN_START_PATH, key, { callback: SIGN_IN_CALLBACK })).answer,
    ).toEqual({ reason: "unavailable" });
    commons.service.isDown = false;
    yield* TestClock.adjust("5 seconds");
    expect(yield* commons.signIn(key)).toMatchObject({ memberName: "Alice" });
  }).pipe(Effect.scoped),
);

it.effect("moves nobody to Z3's list while the settings of before name another service", () =>
  Effect.gen(function* () {
    const logged: Array<string> = [];
    const layerLog = Logger.layer([
      Logger.make(({ message }) => void logged.push(String(message))),
    ]);
    const before = yield* makeCommons({
      isPlain: true,
      config: { T3CODE_EMAIL_ATTESTER_URL: "https://mail.example.com" },
    }).pipe(Effect.provide(layerLog));
    const { sql } = before;
    const methodsOf = ({ context }: typeof before) =>
      Effect.map(Context.get(context, Enrollment.Enrollment).challenge(), ({ methods }) => methods);
    expect(yield* methodsOf(before)).toEqual(["key"]);
    expect((yield* before.open(COMMONS_SIGN_IN_PATH)).status).toBe(404);
    yield* before.exchange((yield* before.auth.issuePairingCredential()).credential);
    expect(logged.join("\n")).toContain("t3 commons-sign-in --to");
    // Taking the setting out is no choice.
    expect(yield* methodsOf(yield* makeCommons({ isPlain: true, database: sql }))).toEqual(["key"]);
    yield* move(sql, { to: z3 });
    const config = { T3CODE_EMAIL_ATTESTER_URL: "https://mail.example.com" };
    const chosen = yield* makeCommons({ isPlain: true, database: sql, config });
    expect(yield* methodsOf(chosen)).toEqual(["key", "email"]);

    const same = { T3CODE_EMAIL_ATTESTER_URL: Z3_ISSUER, T3CODE_EMAIL_ORIGINS: origin };
    expect(yield* methodsOf(yield* makeCommons({ isPlain: true, config: same }))).toEqual([
      "key",
      "email",
    ]);
  }).pipe(Effect.scoped),
);

/** What a server from before one service signed everyone in has in its database. */
const asBefore = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* sql`ALTER TABLE shared_environment ADD COLUMN email_issuer TEXT`;
    yield* sql`ALTER TABLE shared_environment DROP COLUMN must_choose_sign_in`;
    yield* sql`ALTER TABLE shared_sign_in DROP COLUMN with_links`;
    yield* sql`CREATE TABLE shared_email_checks (
      principal TEXT PRIMARY KEY, email TEXT, issuer TEXT, sub TEXT, token TEXT,
      until INTEGER NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0, refused_at INTEGER)`;
  });

it.effect("a commons that was closed before stays closed, whatever else its database says", () =>
  Effect.gen(function* () {
    const { auth, exchange, signInApp, store, use, context } = yield* makeCommons({
      prepare: (sql) =>
        Effect.gen(function* () {
          yield* asBefore(sql);
          // What an ordinary commons would act on at its start.
          yield* sql`UPDATE shared_environment SET email_issuer = ${Z3_ISSUER}`;
        }),
    });
    expect(store.isClosed()).toBe(true);
    const key = makeDpopKey();
    const { memberId, token } = yield* signInApp(key);
    yield* use(key, token.access_token);
    expect(yield* store.isActive(memberId)).toBe(true);
    yield* Effect.flip(exchange((yield* auth.createPairingLink()).credential, key));
    expect(yield* guestLinkRefusal(context)).toBe("disabled");
  }).pipe(Effect.scoped),
);

const own: SignInSetting = { issuer, clientId, lasts: Duration.days(7) };
/** What `t3 commons-sign-in --confirm` does to the database while no server runs. */
const move = (
  sql: SqlClient.SqlClient,
  change: Omit<Parameters<typeof changeSignIn>[1], "defaults">,
) =>
  sql
    .withTransaction(changeSignIn(sql, { ...change, defaults }))
    .pipe(Effect.tap(({ problems }) => Effect.sync(() => expect(problems).toEqual([]))));

it.effect("no way in from before a change works again after changing back", () =>
  Effect.gen(function* () {
    const commons = yield* makeCommons({
      isPlain: true,
      prepare: (sql) => sql`UPDATE shared_grants SET state = 'active'`,
    });
    const { auth, context, exchange, link, multiplayer, sql, store } = commons;
    const key = makeDpopKey();
    yield* sql`INSERT INTO shared_thread_people (person_id, email, name) VALUES ('ida', 'ida@example.com', 'Ida')`;
    yield* sql`INSERT INTO shared_thread_invites (invite_id, person_id, thread_id, created_at)
      VALUES (${inviteId}, 'ida', 'thread:1', '')`;
    const { token: bobCode = "" } = yield* multiplayer.run(owner, {
      type: "member.add",
      name: "Bob",
    });
    const bob = yield* exchange(bobCode);
    const ask = (token: string) =>
      auth.authenticateHttpRequest(requestWith("/api/auth/session", bearer(token)));
    const { subject } = yield* ask(bob.access_token);
    const memberId = MultiplayerStore.memberSubject(OWNER_MEMBER_ID);
    const sessions = yield* Effect.forEach(
      [
        "browser",
        "one-time-token",
        EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
        "cli",
        "desktop-bootstrap",
        "a subject of their own",
        invitedId("ida"),
      ],
      (of) => auth.issueSession({ subject: of }),
    );
    const tokens = [bob.access_token, ...sessions.map(({ token }) => token)];
    const phone = yield* exchange((yield* auth.createPairingLink()).credential, key);
    const codes = yield* Effect.all([
      auth.createPairingLink(),
      auth.createPairingLink({ subject: EnvironmentAuth.CLOUD_CONNECT_SUBJECT }),
      auth.createPairingLink({ purpose: "startup" }),
      auth.createPairingLink({ proofKeyThumbprint: key.thumbprint }),
    ]);
    const { token: invitation = "" } = yield* multiplayer.run(owner, {
      type: "member.invite",
      name: "Kim",
      email: null,
      keys: [],
      link: true,
    });
    const laptop = yield* link(owner);
    const useLink = auth.authenticateMcpClient(
      requestWith("/mcp", bearer(laptop.access_token), "POST"),
    );
    const app = yield* auth.issueMcpClientSession({
      label: "Claude",
      access: "read-only",
      peerLink: false,
      client: { deviceType: "bot" },
    });
    yield* store.bindAppSession(app.sessionId, { name: "Claude", canComment: false });
    const useApp = auth.authenticateMcpClient(requestWith("/mcp", bearer(app.token), "POST"));
    yield* sql`INSERT INTO shared_link_codes (code_hash, member_id, environment_id, label, access, expires_at)
      VALUES ('link', 'owner', 'laptop', 'Laptop', 'read-only', 1e15)`;
    yield* sql`INSERT INTO shared_thread_follow_codes VALUES ('follow', 'ida', 1e15)`;
    yield* sql`INSERT INTO auth_connect_devices (proof_key_thumbprint, approved_at) VALUES ('tablet', '')`;
    for (const token of tokens) yield* ask(token);
    yield* useLink;
    yield* useApp;

    yield* move(sql, { to: own });
    yield* move(sql, { to: z3 });
    for (const token of tokens) yield* Effect.flip(ask(token));
    yield* Effect.flip(auth.renewAccessToken(phone.access_token, key.thumbprint, Effect.void));
    for (const { credential } of codes) {
      yield* Effect.flip(exchange(credential, key));
      yield* Effect.flip(auth.createBrowserSession(credential, { deviceType: "desktop" }));
    }
    yield* Effect.flip(useLink);
    yield* Effect.flip(sql.withTransaction(admit(sql, { token: invitation })));
    for (const table of [
      "shared_link_codes",
      "shared_thread_follow_codes",
      "auth_connect_devices",
      "auth_sessions WHERE revoked_at IS NULL AND session_id NOT IN (SELECT session_id FROM shared_app_sessions)",
      "auth_pairing_links WHERE revoked_at IS NULL AND consumed_at IS NULL",
      "shared_thread_invites WHERE revoked_at IS NULL",
    ]) {
      expect(yield* sql.unsafe(`SELECT 1 FROM ${table}`), table).toEqual([]);
    }
    yield* useApp;

    // Bob has an email from nowhere, so the owner gives him a device as before.
    expect(subject).not.toBe(memberId);
    const next = yield* multiplayer.run(owner, {
      type: "device.link",
      memberId: MultiplayerStore.memberOfSession({ subject }),
    });
    yield* ask((yield* exchange(next.token ?? "")).access_token);
    // Whose thread it is can hang on the link it came by, and on nothing else.
    const again = yield* makeCommons({ isPlain: true, database: sql });
    const [{ session_id: old }] = (yield* sql<{ session_id: string }>`
      SELECT session_id FROM shared_link_sessions`) as [{ session_id: string }];
    expect(again.store.linkSession(old)?.memberId).toBe(OWNER_MEMBER_ID);
    expect(Context.get(context, MultiplayerStore.MultiplayerStore).linkSession(old)).toBeDefined();
  }).pipe(Effect.scoped),
);

it.effect("people move to another sign-in and back with their email, and stay who they are", () =>
  Effect.gen(function* () {
    const atZ3 = yield* makeCommons({
      isPlain: true,
      prepare: (sql) => sql`DELETE FROM shared_grants WHERE member_id = ${OWNER_MEMBER_ID}`,
    });
    const { sql } = atZ3;
    const aliceId = (yield* sql<{
      id: MemberId;
    }>`SELECT id FROM shared_members WHERE name = 'Alice'`)[0]!.id;
    const thread = { threadId: ThreadId.make("thread:alice"), memberId: aliceId };
    yield* atZ3.store.claimThread(thread);
    // Alice linked a computer with her key, and the owner one without.
    // She joined with a one-time link, her email and a key, and the link is still on record.
    yield* sql`UPDATE shared_grants SET state = 'active',
      invite_token_hash = 'spent', invite_consumed_at = ''`;
    yield* sql`INSERT INTO shared_grant_keys (grant_id, member_id, key_id, source, added_at)
      SELECT grant_id, member_id, 'key:1', 'enrolled', '' FROM shared_grants`;
    const linkFor = Effect.fnUntraced(function* (memberId: MemberId, keyId?: string) {
      const session = yield* atZ3.auth.issueMcpClientSession({
        label: "Laptop",
        access: "approval-required",
        peerLink: true,
        client: { deviceType: "bot" },
      });
      const binding = {
        memberId,
        environmentId: EnvironmentId.make("laptop"),
        label: "Laptop",
        access: "approval-required",
        ...(keyId === undefined ? {} : { keyId }),
      } as const;
      yield* atZ3.store.bindLinkSession(session.sessionId, binding);
      return session;
    });
    const links = [yield* linkFor(aliceId, "key:1"), yield* linkFor(OWNER_MEMBER_ID)] as const;
    const isPaused = Effect.fnUntraced(function* (
      {
        store,
        sessions,
      }: Pick<Effect.Success<ReturnType<typeof makeCommons>>, "store" | "sessions">,
      { sessionId }: { readonly sessionId: string },
    ) {
      yield* sessions.verifyActive(sessionId as never);
      const binding = store.linkSession(sessionId)!;
      const paused = yield* store.isLinkPaused(binding);
      expect(yield* store.isLinkActive(binding)).toBe(!paused);
      return paused;
    });

    // Nothing but the rule for confirmed emails, now off again, ever knew the owner's.
    yield* asBefore(sql);
    yield* sql`INSERT INTO shared_email_checks (principal, email, until)
      VALUES (${MultiplayerStore.memberSubject(OWNER_MEMBER_ID)}, 'boss@example.com', 0)`;
    yield* move(sql, { to: own });
    const there = yield* makeCommons({ database: sql });
    for (const link of links) expect(yield* isPaused(there, link)).toBe(true);
    const signInAs = (commons: typeof there, sub: string, email: string) => {
      commons.service.account = { sub, email, email_verified: true };
      return commons.signInApp(makeDpopKey());
    };
    expect((yield* signInAs(there, "1", alice)).memberId).toBe(aliceId);
    expect(yield* isPaused(there, links[0])).toBe(false);
    expect(yield* isPaused(there, links[1])).toBe(true);
    expect((yield* signInAs(there, "2", "boss@example.com")).memberId).toBe(OWNER_MEMBER_ID);
    expect(yield* isPaused(there, links[1])).toBe(false);
    expect(yield* there.store.memberThread(thread.threadId)).toEqual(thread);
    // The account counts there, whatever its email becomes, and the next service gets that email.
    yield* signInAs(there, "1", "alice@new.example.com");

    // Another client, where the same subjects stand for other people.
    yield* move(sql, { to: { ...own, clientId: "another client" } });
    const elsewhere = yield* makeCommons({ database: sql, client: "another client" });
    expect(yield* isPaused(elsewhere, links[0])).toBe(true);
    elsewhere.service.account = { sub: "1", email: alice, email_verified: true };
    expect(yield* elsewhere.signIn(makeDpopKey())).toEqual({ reason: "not_invited" });
    expect((yield* signInAs(elsewhere, "1", "boss@example.com")).memberId).toBe(OWNER_MEMBER_ID);
    expect((yield* signInAs(elsewhere, "2", "alice@new.example.com")).memberId).toBe(aliceId);

    yield* move(sql, { to: z3 });
    const back = yield* makeCommons({ isPlain: true, database: sql });
    for (const { sessionId } of links) yield* Effect.flip(back.sessions.verifyActive(sessionId));
    const join = (email: string) => {
      back.service.account = { email, email_verified: true };
      return back.signIn(makeDpopKey());
    };
    expect(yield* join("alice@new.example.com")).toMatchObject({ memberId: aliceId });
    expect(yield* join("boss@example.com")).toMatchObject({ memberId: OWNER_MEMBER_ID });
    expect(yield* join(alice)).toEqual({ reason: "not_invited" });
    expect(yield* back.store.memberThread(thread.threadId)).toEqual(thread);
  }).pipe(Effect.scoped),
);

/** A commons with "Require a confirmed email" on, as the last server with it left it. */
const makeRuledCommons = Effect.fnUntraced(function* () {
  const commons = yield* makeCommons({ isPlain: true });
  const { auth, multiplayer, sql } = commons;
  const rays = yield* makeMemberKey();
  const nats = yield* makeMemberKey();
  for (const name of ["Bob", "Kim", "Lee"]) {
    yield* multiplayer.run(owner, { type: "member.add", name });
  }
  const tokens = new Map<string, string>();
  for (const [name, email, keys] of [
    ["Nat", null, [nats.id]],
    ["Pat", "pat@example.com", []],
    ["Ray", null, [rays.id]],
  ] as const) {
    const { token = "" } = yield* multiplayer.run(owner, {
      type: "member.invite",
      name,
      email: email === null ? null : asEmail(email),
      keys,
      link: name !== "Nat",
    });
    tokens.set(name, token);
  }
  const ids = Object.fromEntries(
    (yield* sql<{ id: MemberId; name: string }>`SELECT id, name FROM shared_members`).map(
      ({ id, name }) => [name, id],
    ),
  ) as Record<string, MemberId>;
  // Everyone but Pat has joined, Ray with a link and both with a key.
  yield* sql`UPDATE shared_grants SET state = 'active', invite_consumed_at = '2026-01-01'
    WHERE member_id != ${ids.Pat}`;
  yield* sql`INSERT INTO shared_thread_people (person_id, email, name, verified_issuer, verified_sub)
    VALUES ('ida', 'ida@example.com', 'Ida', ${Z3_ISSUER}, '9')`;
  yield* sql`INSERT INTO shared_thread_invites (invite_id, person_id, thread_id, created_at)
    VALUES (${inviteId}, 'ida', 'thread:1', '')`;
  const sessions = new Map<string, AuthSessionId>();
  // What they had to bring stands in the way of handing them a session without it.
  const required = yield* sql<{ id: string; email: string | null; key: number }>`
    SELECT member_id AS id, require_email AS email, require_key AS key FROM shared_grants`;
  yield* sql`UPDATE shared_grants SET require_email = NULL, require_key = 0`;
  for (const [name, subject] of [
    ...Object.entries(ids).map(([name, id]) => [name, MultiplayerStore.memberSubject(id)] as const),
    ["Ida", invitedId("ida")] as const,
  ]) {
    if (name === "Pat") continue;
    sessions.set(name, (yield* auth.issueSession({ subject })).sessionId);
  }
  for (const { id, email, key } of required) {
    yield* sql`UPDATE shared_grants SET require_email = ${email}, require_key = ${key}
      WHERE member_id = ${id}`;
  }
  const code = yield* auth.createPairingLink({ subject: MultiplayerStore.memberSubject(ids.Bob!) });
  const leesCode = yield* auth.createPairingLink({
    subject: MultiplayerStore.memberSubject(ids.Lee!),
  });
  yield* asBefore(sql);
  yield* sql`UPDATE shared_environment SET email_issuer = ${Z3_ISSUER}`;
  // Alice was taken off the list, Bob's three days are over, and Lee confirmed lately. Ray's email
  // is known from nowhere else. Nobody ever heard of one of Kim's or Nat's.
  for (const [name, until, refused] of [
    ["Alice", 1e15, 1],
    ["Bob", 0, null],
    ["Lee", 1e15, null],
    ["Ray", 0, null],
  ] as const) {
    yield* sql`INSERT INTO shared_email_checks (principal, email, until, refused_at, token, issuer)
      VALUES (${MultiplayerStore.memberSubject(ids[name]!)}, ${`${name.toLowerCase()}@example.com`},
        ${until}, ${refused}, 'token', ${Z3_ISSUER})`;
  }
  const whoIsIn = (of: Pick<typeof commons, "sessions">) =>
    Effect.filter([...sessions.keys()], (name) =>
      Effect.isSuccess(of.sessions.verifyActive(sessions.get(name)!)),
    );
  return { commons, sql, ids, tokens, rays, nats, code, leesCode, whoIsIn };
});

it.effect("whom the rule for confirmed emails kept out has one way back, and others stay in", () =>
  Effect.gen(function* () {
    const ruled = yield* makeRuledCommons();
    const { sql, ids, tokens, rays, nats, code, leesCode, whoIsIn } = ruled;
    const commons = yield* makeCommons({ isPlain: true, database: sql });
    const { context, exchange, multiplayer, service, signIn } = commons;
    expect(yield* whoIsIn(commons)).toEqual(["Owner", "Lee"]);
    // Nobody ever refused Bob, so what he started goes on.
    expect(yield* commons.store.isActive(ids.Bob!)).toBe(true);
    expect(yield* commons.store.isActive(ids.Alice!)).toBe(false);
    yield* Effect.flip(exchange(code.credential));
    yield* exchange(leesCode.credential);
    expect(
      yield* sql`SELECT guest_links_ended_at IS NOT NULL AS ended, email_issuer FROM shared_environment`,
    ).toEqual([{ ended: 1, email_issuer: null }]);
    expect(yield* sql`SELECT 1 FROM sqlite_master WHERE name = 'shared_email_checks'`).toEqual([]);

    const key = makeDpopKey();
    const join = (email: string, parts: SignInParts = {}) => {
      service.account = { email, email_verified: true };
      return signIn(key, parts);
    };
    // The link that Ray once used and the one that Pat never did are over. Their emails are not.
    for (const name of ["Ray", "Pat"]) {
      const inviteToken = tokens.get(name) ?? "";
      expect(yield* join(`${name.toLowerCase()}@example.com`, { inviteToken })).toEqual({
        reason: "link_invalid",
      });
    }
    expect(yield* join("ray@example.com")).toEqual({ reason: "key_required" });
    for (const [name, parts] of [
      ["Alice", {}],
      ["Bob", {}],
      ["Pat", {}],
      ["Ray", { prove: rays.proveTo(context) }],
    ] as const) {
      expect(yield* join(`${name.toLowerCase()}@example.com`, parts), name).toMatchObject({
        memberId: ids[name],
      });
    }
    // Without an email there is no way, neither by a key nor by a link from the owner.
    const { challenge, enroll } = Context.get(context, Enrollment.Enrollment);
    const { challengeToken, nonce } = yield* challenge();
    const keyProof = yield* nats.proveTo(context)(nonce, key);
    const proof = { thumbprint: key.thumbprint, consume: Effect.void };
    yield* Effect.flip(enroll({ challengeToken, keyProof }, proof, new URL(origin)));
    for (const name of ["Nat", "Kim"]) {
      const memberId = ids[name]!;
      yield* Effect.flip(multiplayer.run(owner, { type: "device.link", memberId }));
    }
    // Someone invited to a thread comes back the same way, and as nobody else.
    const invitation = { inviteToken: threadInviteToken(inviteId) };
    expect(yield* join("eve@example.com", invitation)).toEqual({ reason: "other_person" });
    expect(yield* join("ida@example.com", invitation)).toMatchObject({
      memberId: invitedId("ida"),
      threadId: "thread:1",
    });
    expect(yield* join("ida@example.com")).toEqual({ reason: "not_invited" });

    // The next start finds nothing to do, and the owner can still give Kim an email.
    const again = yield* makeCommons({ isPlain: true, database: sql });
    expect(yield* whoIsIn(again)).toEqual(["Owner", "Lee"]);
    yield* move(sql, { emails: ["Kim=kim@example.com"] });
    expect(yield* join("kim@example.com")).toMatchObject({ memberId: ids.Kim });
  }).pipe(Effect.scoped),
);

it.effect("a start that fails halfway through that leaves everything as it was", () =>
  Effect.gen(function* () {
    const { commons: before, sql, whoIsIn } = yield* makeRuledCommons();
    const wereIn = yield* whoIsIn(before);
    const grants = sql`SELECT * FROM shared_grants`;
    const old = yield* grants;
    yield* sql`CREATE TRIGGER crash BEFORE UPDATE OF email_issuer ON shared_environment
      BEGIN SELECT RAISE(ABORT, 'crash'); END`;
    expect((yield* Effect.exit(makeCommons({ isPlain: true, database: sql })))._tag).toBe(
      "Failure",
    );
    expect(yield* whoIsIn(before)).toEqual(wereIn);
    expect(yield* grants).toEqual(old);
    expect(yield* sql`SELECT 1 FROM shared_email_checks`).toHaveLength(4);
    yield* sql`DROP TRIGGER crash`;
    const commons = yield* makeCommons({ isPlain: true, database: sql });
    expect(yield* whoIsIn(commons)).toEqual(["Owner", "Lee"]);
  }).pipe(Effect.scoped),
);

it.effect("closing a commons before its next start ends the rule first", () =>
  Effect.gen(function* () {
    const { sql, ids, rays, whoIsIn } = yield* makeRuledCommons();
    const plan = yield* move(sql, {
      to: own,
      emails: ["owner=owner@example.com", "Kim=kim@example.com"],
    });
    expect(plan).toMatchObject({ hadEmailRule: true, wasClosed: false });
    expect(plan.people.flatMap(({ name, isShutOut }) => (isShutOut ? [name] : []))).toEqual([
      "Alice",
      "Kim",
      "Nat",
      "Pat",
    ]);
    const commons = yield* makeCommons({ database: sql });
    expect(yield* whoIsIn(commons)).toEqual([]);
    const join = (name: string, parts?: SignInParts) => {
      const email = `${name.toLowerCase()}@example.com`;
      commons.service.account = { sub: name, email, email_verified: true };
      return commons.signIn(makeDpopKey(), parts);
    };
    for (const name of ["Alice", "Bob", "Kim"]) {
      expect(yield* join(name), name).toMatchObject({ memberId: ids[name] });
    }
    // A required key stays required, also there and for someone known.
    for (const _ of [1, 2]) {
      expect(yield* join("Ray")).toEqual({ reason: "key_required" });
      expect(yield* join("Ray", { prove: rays.proveTo(commons.context) })).toMatchObject({
        memberId: ids.Ray,
      });
    }
  }).pipe(Effect.scoped),
);

it.effect("forgets once who people were at the service that the old settings named", () =>
  Effect.gen(function* () {
    const { sql } = yield* makeCommons({ isPlain: true });
    const upgrade = upgradeSignIn(sql, { ...defaults, attester: issuer, namedAnother: true });
    const subs = sql<{ sub: string | null }>`SELECT verified_sub AS sub FROM shared_thread_people`;
    yield* sql`INSERT INTO shared_thread_people (person_id, email, name, verified_issuer, verified_sub)
      VALUES ('ida', 'ida@example.com', 'Ida', ${issuer}, 'cloudflare id')`;
    yield* asBefore(sql);
    yield* MultiplayerStore.createTables(sql);
    yield* upgrade;
    expect(yield* subs).toEqual([{ sub: null }]);
    yield* sql`UPDATE shared_thread_people SET verified_issuer = ${issuer}, verified_sub = 'any id'`;
    yield* upgrade;
    expect(yield* subs).toEqual([{ sub: "any id" }]);

    // Someone's own environment records no service, and its old setting may be gone already.
    yield* sql`CREATE TABLE shared_email_checks (principal TEXT PRIMARY KEY)`;
    yield* sql`DELETE FROM shared_environment`;
    yield* upgradeSignIn(sql, { ...defaults, attester: undefined, namedAnother: false });
    expect(yield* subs).toEqual([{ sub: null }]);
  }).pipe(Effect.scoped),
);

it.effect("finds people by email once more after an older server signed them in", () =>
  Effect.gen(function* () {
    const commons = yield* makeCommons({ isPlain: true });
    const { sql } = commons;
    const key = makeDpopKey();
    const device = yield* commons.signInApp(key);
    yield* asBefore(sql);
    yield* sql`UPDATE shared_grants SET verified_email_sub = 'cloudflare id'
      WHERE member_id = ${device.memberId}`;
    yield* sql`INSERT INTO shared_thread_people (person_id, email, name, verified_issuer, verified_sub)
      VALUES ('ida', 'ida@example.com', 'Ida', ${Z3_ISSUER}, 'other id'),
        ('uma', 'uma@example.com', 'Uma', ${Z3_ISSUER}, 'email:hash'),
        ('max', 'max@example.com', 'Max', ${issuer}, 'an account elsewhere')`;
    const next = yield* makeCommons({ isPlain: true, database: sql });
    yield* next.sessions.verifyActive(device.sessionId);
    expect(
      yield* sql`SELECT verified_sub AS sub FROM shared_thread_people ORDER BY person_id`,
    ).toEqual([{ sub: null }, { sub: "an account elsewhere" }, { sub: "email:hash" }]);
    expect(yield* next.signIn(key)).toMatchObject({ memberId: device.memberId });
  }).pipe(Effect.scoped),
);

it.effect("opening a closed commons and closing it again brings nothing back", () =>
  Effect.gen(function* () {
    const closed = yield* makeCommons();
    const { sql } = closed;
    const key = makeDpopKey();
    const device = yield* closed.signInApp(key);
    yield* move(sql, { to: { ...own, lasts: undefined } });
    const opened = yield* makeCommons({ database: sql });
    expect(opened.store.isClosed()).toBe(false);
    yield* Effect.flip(opened.use(key, device.token.access_token));
    // The account is the same one, so nobody is asked for an invited email again.
    opened.service.account = { sub: "account-1", email: "a@new.example.com", email_verified: true };
    const again = yield* opened.signInApp(key);
    expect(again.memberId).toBe(device.memberId);
    const { credential } = yield* opened.auth.issuePairingCredential();
    const paired = yield* opened.exchange(credential);

    yield* move(sql, { to: own, emails: ["Alice=a@new.example.com"] });
    const last = yield* makeCommons({ database: sql });
    yield* Effect.flip(last.use(key, again.token.access_token));
    yield* Effect.flip(
      last.auth.authenticateHttpRequest(requestWith("/api/x", bearer(paired.access_token))),
    );
  }).pipe(Effect.scoped),
);

it.effect("a corrected email lets a new account in as the same person, and ends the old one", () =>
  Effect.gen(function* () {
    const { link, service, sessions, signIn, signInApp, sql } = yield* makeCommons({
      prepare: (sql) => sql`UPDATE shared_grants SET state = 'active'`,
    });
    service.account = { sub: "owner", email: "owner@example.com", email_verified: true };
    const boss = yield* signInApp(makeDpopKey());
    service.account = { sub: "old", email: alice, email_verified: true };
    const before = yield* signInApp(makeDpopKey());
    const laptop = yield* link({ ...owner, memberId: before.memberId }).pipe(
      Effect.flatMap(({ access_token }) => sessions.verify(access_token)),
    );
    service.account = { sub: "new", email: alice, email_verified: true };
    expect(yield* signIn(makeDpopKey())).toEqual({ reason: "not_invited" });

    yield* move(sql, { emails: [`Alice=${alice}`] });
    yield* Effect.flip(sessions.verifyActive(before.sessionId));
    yield* Effect.flip(sessions.verifyActive(laptop.sessionId));
    yield* sessions.verifyActive(boss.sessionId);
    expect((yield* signInApp(makeDpopKey())).memberId).toBe(before.memberId);
    service.account = { sub: "old", email: alice, email_verified: true };
    expect(yield* signIn(makeDpopKey())).toEqual({ reason: "not_invited" });
  }).pipe(Effect.scoped),
);
