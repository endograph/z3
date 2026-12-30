import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  MCP_PEER_LINK_SOFTWARE_ID,
} from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PeerClientPairing from "../peer/PeerClientPairing.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BetaGate from "./BetaGate.ts";
import * as MemberLinks from "./MemberLinks.ts";
import { MEMBER_SCOPES } from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { addGrant, admit, revokeKey } from "./grants.ts";

const layer = Layer.mergeAll(
  MemberLinks.layerOAuth.pipe(Layer.provide(McpOAuth.layer)),
  PeerClientPairing.layerIssuer,
).pipe(
  Layer.provide(BetaGate.layerOff),
  Layer.provideMerge(MemberLinks.layerAuth),
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provideMerge(MultiplayerStore.layer.pipe(Layer.provide(ProjectionStore.layer))),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provideMerge(
    Layer.effectDiscard(Effect.flatMap(SqlClient.SqlClient, MultiplayerStore.recordShared)).pipe(
      Layer.provideMerge(Sqlite.layerMemory),
    ),
  ),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-member-links-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const alice = MemberId.make("alice");
const link = {
  memberId: alice,
  environmentId: EnvironmentId.make("alice-laptop"),
  label: "Alice's laptop",
  access: "approval-required",
} as const;
const redirectUri = "http://localhost/callback";
const verifier = "a".repeat(43) + "-verifier-for-tests";
const urls = { issuer: "https://box.example", resource: "https://box.example/mcp" };
const requestWith = (headers: Record<string, string> = {}) =>
  HttpServerRequest.fromWeb(new Request("https://box.example/mcp", { headers }));

const share = Effect.gen(function* () {
  const store = yield* MultiplayerStore.MultiplayerStore;
  yield* store.saveMember({ id: alice, name: "Alice", removed: false });
});

const linkCodeFor = Effect.fnUntraced(function* (access: MultiplayerStore.LinkBinding["access"]) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return (yield* auth.issuePairingCredential({ access, purpose: "peer-link" })).credential;
});
const linkCode = linkCodeFor(link.access);

const approveWith = Effect.fnUntraced(function* (
  code: string,
  software: string | undefined = MCP_PEER_LINK_SOFTWARE_ID,
  access: MultiplayerStore.LinkBinding["access"] = link.access,
) {
  const oauth = yield* McpOAuth.McpOAuth;
  const client = yield* oauth.register({
    client_name: "Alice's laptop",
    redirect_uris: [redirectUri],
    ...(software === undefined ? {} : { software_id: software }),
  });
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
  const redirect = yield* oauth.approve({
    request: requestWith(),
    authorization,
    decision: { _tag: "pairing-code", code, access },
  });
  const exchange = oauth.exchangeCode({
    request: requestWith(),
    urls,
    token: {
      grant_type: "authorization_code",
      code: Redacted.make(new URL(redirect).searchParams.get("code") ?? ""),
      redirect_uri: redirectUri,
      client_id: client.clientId,
      code_verifier: Redacted.make(verifier),
    },
  });
  return { exchange };
});

const authenticate = Effect.fnUntraced(function* (token: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth.authenticateMcpClient(requestWith({ authorization: `Bearer ${token}` }));
});

it.effect("a link works for the person who asked for it, until they are removed", () =>
  Effect.gen(function* () {
    yield* share;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const code = yield* linkCode;
    yield* store.bindLinkCode(MultiplayerStore.hashLinkCode(code), link, Duration.minutes(1));

    const issued = yield* (yield* approveWith(code)).exchange;
    const { sessionId } = yield* authenticate(issued.access_token);
    expect(store.linkSession(sessionId)).toEqual(link);

    yield* store.saveMember({ id: alice, name: "Alice", removed: true });
    yield* Effect.flip(authenticate(issued.access_token));
  }).pipe(Effect.provide(layer)),
);

it.effect("a code nobody in the environment asked for links nothing", () =>
  Effect.gen(function* () {
    yield* share;
    const error = yield* Effect.flip(approveWith(yield* linkCode));
    expect(error).toBeInstanceOf(McpOAuth.McpOAuthPageError);
  }).pipe(Effect.provide(layer)),
);

it.effect("removing a person ends the link they were in the middle of making", () =>
  Effect.gen(function* () {
    yield* share;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const code = yield* linkCode;
    yield* store.bindLinkCode(MultiplayerStore.hashLinkCode(code), link, Duration.minutes(1));
    const { exchange } = yield* approveWith(code);
    yield* store.saveMember({ id: alice, name: "Alice", removed: true });
    const error = yield* Effect.flip(exchange);
    expect(error.error).toBe("invalid_grant");
  }).pipe(Effect.provide(layer)),
);

it.effect("an app that no person linked cannot connect to a commons", () =>
  Effect.gen(function* () {
    yield* share;
    const refused = yield* Effect.flip(approveWith("ABCDEFGHJKLM", "some-other-app"));
    expect(refused).toBeInstanceOf(McpOAuth.McpOAuthPageError);
  }).pipe(Effect.provide(layer)),
);

it.effect("a guest link is listed for the owner and whose thread it is, not for others", () =>
  Effect.gen(function* () {
    const ownerThread = ThreadId.make("thread:olive");
    const ownThread = ThreadId.make("thread:alice");
    const guestLink = { threadId: ownerThread, guestName: "Alice" };
    const ownLink = { threadId: ownThread, guestName: "Sam" };
    const shares = [guestLink, ownLink];
    const listFor = (subject: string) =>
      MultiplayerStore.managedBy(
        MultiplayerStore.memberOfSession({ sessionId: AuthSessionId.make("device"), subject }),
      )(shares);
    expect(yield* listFor("desktop-bootstrap")).toEqual(shares);
    yield* share;
    const store = yield* MultiplayerStore.MultiplayerStore;
    yield* store.claimThread({ threadId: ownerThread, memberId: OWNER_MEMBER_ID });
    yield* store.claimThread({ threadId: ownThread, memberId: alice });
    expect(yield* listFor("custom-cli-subject")).toEqual(shares);
    expect(yield* listFor(MultiplayerStore.memberSubject(alice))).toEqual([ownLink]);
    expect(yield* listFor("mcp-client")).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

const laptopKey = "key:mldsa65:" + "A".repeat(64);
const desktopKey = "key:es384:" + "B".repeat(64);

/** An active member who signed in with their laptop's key and may use their desktop's. */
const enroll = Effect.fnUntraced(function* (memberId: MemberId) {
  yield* share;
  const sql = yield* SqlClient.SqlClient;
  yield* addGrant(sql, memberId, { name: "Alice", email: null, keys: [laptopKey, desktopKey] });
  const exp = (yield* Clock.currentTimeMillis) + 60_000;
  yield* sql.withTransaction(admit(sql, { nonce: "enroll", exp, key: laptopKey }));
});

/** The session of a link that Alice's own environment made. */
const linkAs = Effect.fnUntraced(function* (binding: MultiplayerStore.LinkBinding) {
  const store = yield* MultiplayerStore.MultiplayerStore;
  const code = yield* linkCodeFor(binding.access);
  yield* store.bindLinkCode(MultiplayerStore.hashLinkCode(code), binding, Duration.minutes(1));
  const { exchange } = yield* approveWith(code, undefined, binding.access);
  return yield* authenticate((yield* exchange).access_token);
});

const pair = Effect.fnUntraced(function* (
  caller: EnvironmentAuth.McpClientSession,
  clientLabel = "Alice's iPhone",
  scopes: ReadonlyArray<AuthEnvironmentScope> = AuthStandardClientScopes,
) {
  const issuer = yield* PeerClientPairing.PeerClientPairingIssuer;
  return (yield* issuer.issue(caller, { scopes, clientLabel })).credential;
});

const redeem = Effect.fnUntraced(function* (credential: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* auth.exchangeBootstrapCredentialForAccessToken(credential, undefined, {
    deviceType: "mobile",
  });
});

const enrollAlice = enroll(alice);

const sessionsOf = Effect.fnUntraced(function* (memberId: MemberId) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const subject = MultiplayerStore.memberSubject(memberId);
  return (yield* auth.listSessions()).filter((session) => session.subject === subject);
});

it.effect.each(["read-only", "full-access"] as const)(
  "a %s link pairs a member's devices only if they said so, and never as the owner",
  (access) =>
    Effect.gen(function* () {
      yield* enrollAlice;
      const unasked = yield* linkAs({ ...link, access });
      const declined = yield* linkAs({ ...link, access, enrollDevices: false });
      for (const caller of [unasked, declined]) {
        const refused = yield* Effect.flip(pair(caller));
        expect(refused._tag).toBe("PeerClientPairingRefused");
      }

      const caller = yield* linkAs({ ...link, access, enrollDevices: true, keyId: laptopKey });
      const all = yield* redeem(yield* pair(caller));
      expect(new Set(all.scope.split(" "))).toEqual(new Set(MEMBER_SCOPES));
      const narrow = yield* redeem(
        yield* pair(caller, "Alice's watch", [AuthOrchestrationReadScope, AuthAccessWriteScope]),
      );
      expect(narrow.scope).toBe(AuthOrchestrationReadScope);
      expect(yield* sessionsOf(alice)).toHaveLength(2);
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const subjects = (yield* auth.listSessions()).map((session) => session.subject);
      expect(subjects).not.toContain("one-time-token");
    }).pipe(Effect.provide(layer)),
);

it.effect("pairing devices does not let a read-only link make a stronger link", () =>
  Effect.gen(function* () {
    yield* enrollAlice;
    const issuer = yield* PeerClientPairing.PeerClientPairingIssuer;
    const caller = yield* linkAs({
      ...link,
      access: "read-only",
      enrollDevices: true,
      keyId: laptopKey,
    });
    const refused = yield* Effect.flip(
      issuer.issue(caller, {
        scopes: AuthStandardClientScopes,
        clientLabel: "Alice's laptop",
        link: { access: "full-access", sourceEnvironmentId: EnvironmentId.make("other") },
      }),
    );
    expect(refused).toMatchObject({ reason: "not_a_full_access_link" });
  }).pipe(Effect.provide(layer)),
);

it.effect("a link made over a link keeps its key and may not pair devices by itself", () =>
  Effect.gen(function* () {
    yield* enrollAlice;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const issuer = yield* PeerClientPairing.PeerClientPairingIssuer;
    const caller = yield* linkAs({
      ...link,
      access: "full-access",
      enrollDevices: true,
      keyId: laptopKey,
    });
    const tablet = EnvironmentId.make("alice-tablet");
    const { credential } = yield* issuer.issue(caller, {
      scopes: AuthStandardClientScopes,
      clientLabel: "Alice's laptop",
      link: { access: "full-access", sourceEnvironmentId: tablet },
    });
    const made = yield* store.takeLinkCode(MultiplayerStore.hashLinkCode(credential));
    expect(made).toMatchObject({ memberId: alice, environmentId: tablet, keyId: laptopKey });
    expect(made?.enrollDevices ?? false).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect.each([alice, OWNER_MEMBER_ID])(
  "removing a key of %s ends every device paired through its links, and no others",
  (memberId) =>
    Effect.gen(function* () {
      yield* enroll(memberId);
      const sql = yield* SqlClient.SqlClient;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const enrolling = { ...link, memberId, access: "full-access", enrollDevices: true } as const;
      const laptop = yield* linkAs({ ...enrolling, keyId: laptopKey });
      const desktop = yield* linkAs({ ...enrolling, keyId: desktopKey });

      const devices = Array.from({ length: 8 }, (_, index) => `Device ${index}`);
      yield* Effect.forEach(devices, (name) => Effect.flatMap(pair(laptop, name), redeem), {
        concurrency: 4,
      });
      const laptopSessions = (yield* sessionsOf(memberId)).map((session) => session.sessionId);
      expect(laptopSessions).toHaveLength(devices.length);
      yield* redeem(yield* pair(desktop));
      const unused = yield* pair(laptop);

      // Pairings race the removal. Each must be refused or come out worthless.
      const race = Effect.forEach(devices, (name) => Effect.option(pair(laptop, name)), {
        concurrency: "unbounded",
      });
      const [before, removed, after] = yield* Effect.all(
        [race, sql.withTransaction(revokeKey(sql, memberId, laptopKey)), race],
        { concurrency: "unbounded" },
      );
      const racing = [...before, ...after];
      expect(new Set(removed.sessions.map((row) => row.session_id))).toEqual(
        new Set(laptopSessions),
      );
      for (const credential of [unused, ...racing.flatMap(Option.toArray)]) {
        expect(yield* Effect.isFailure(redeem(credential))).toBe(true);
      }
      expect((yield* Effect.flip(pair(laptop)))._tag).toBe("PeerClientPairingRefused");

      // As Multiplayer does with what the removal names.
      for (const row of removed.sessions) yield* auth.revokeSession(row.session_id);
      expect(yield* sessionsOf(memberId)).toHaveLength(1);
      yield* redeem(yield* pair(desktop));
      expect(yield* sessionsOf(memberId)).toHaveLength(2);
    }).pipe(Effect.provide(layer)),
);

it.effect("removing a key ends the links still being made with it", () =>
  Effect.gen(function* () {
    yield* enrollAlice;
    const sql = yield* SqlClient.SqlClient;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const codeWith = Effect.fnUntraced(function* (keyId: string) {
      const code = yield* linkCode;
      const hash = MultiplayerStore.hashLinkCode(code);
      yield* store.bindLinkCode(hash, { ...link, keyId }, Duration.minutes(1));
      return code;
    });
    const unused = yield* codeWith(laptopKey);
    const approved = yield* approveWith(yield* codeWith(laptopKey));
    const other = yield* approveWith(yield* codeWith(desktopKey));

    yield* sql.withTransaction(revokeKey(sql, alice, laptopKey));
    const connects = (code: string) =>
      Effect.flatMap(approveWith(code), ({ exchange }) => exchange);
    expect(yield* Effect.isFailure(connects(unused))).toBe(true);
    expect(yield* Effect.isFailure(approved.exchange)).toBe(true);
    yield* authenticate((yield* other.exchange).access_token);
  }).pipe(Effect.provide(layer)),
);

it.effect("removing a person refuses their pairings, both new and already handed out", () =>
  Effect.gen(function* () {
    yield* enrollAlice;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const enrolling = { ...link, enrollDevices: true } as const;
    const links = [
      yield* linkAs({ ...enrolling, access: "read-only", keyId: laptopKey }),
      yield* linkAs({ ...enrolling, access: "full-access", keyId: desktopKey }),
      yield* linkAs({ ...enrolling, access: "full-access" }),
    ];
    const unused = yield* Effect.forEach(links, (caller) => pair(caller));

    yield* store.saveMember({ id: alice, name: "Alice", removed: true });
    for (const credential of unused) {
      expect(yield* Effect.isFailure(redeem(credential))).toBe(true);
    }
    for (const caller of links) {
      expect((yield* Effect.flip(pair(caller)))._tag).toBe("PeerClientPairingRefused");
    }
    expect(yield* sessionsOf(alice)).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("links from before the choice existed pair no devices, and a choice is kept", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const reopened = Effect.map(
      Layer.build(
        Layer.fresh(
          MultiplayerStore.layer.pipe(
            Layer.provide(ProjectionStore.layer),
            Layer.provide(NodeCrypto.layer),
          ),
        ),
      ),
      Context.get(MultiplayerStore.MultiplayerStore),
    );
    yield* sql`DROP TABLE shared_link_codes`;
    yield* sql`CREATE TABLE shared_link_codes (
      code_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, environment_id TEXT NOT NULL,
      label TEXT NOT NULL, access TEXT NOT NULL, expires_at INTEGER NOT NULL)`;
    yield* sql`DROP TABLE shared_link_sessions`;
    yield* sql`CREATE TABLE shared_link_sessions (
      session_id TEXT PRIMARY KEY, member_id TEXT NOT NULL, environment_id TEXT NOT NULL,
      label TEXT NOT NULL, access TEXT NOT NULL)`;
    yield* sql`INSERT INTO shared_link_sessions
      VALUES ('old', ${alice}, ${link.environmentId}, ${link.label}, 'full-access')`;

    const upgraded = yield* reopened;
    expect(upgraded.linkSession("old")).toMatchObject({ memberId: alice, access: "full-access" });
    expect(upgraded.linkSession("old")?.enrollDevices ?? false).toBe(false);
    const chosen = { ...link, enrollDevices: true, keyId: laptopKey };
    yield* upgraded.saveMember({ id: alice, name: "Alice", removed: false });
    yield* upgraded.bindLinkCode("code", chosen, Duration.minutes(1));
    yield* upgraded.bindLinkSession("new", chosen);

    const restarted = yield* reopened;
    expect(restarted.linkSession("old")?.enrollDevices ?? false).toBe(false);
    expect(restarted.linkSession("new")).toEqual(chosen);
    expect(yield* restarted.takeLinkCode("code")).toEqual(chosen);
  }).pipe(Effect.provide(layer)),
);

const claudeCallback = "https://claude.ai/api/mcp/auth_callback";

/** An outside app's sign-in, as Claude's hosted apps do it. */
const appSignIn = Effect.fnUntraced(function* (redirect = claudeCallback) {
  const oauth = yield* McpOAuth.McpOAuth;
  const client = yield* oauth.register({
    client_name: "Totally Claude",
    redirect_uris: [redirect],
  });
  const authorization = yield* oauth.validateAuthorization({
    urls,
    request: {
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: redirect,
      code_challenge: "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c",
      code_challenge_method: "S256",
    },
  });
  const exchange = (code: string) =>
    oauth.exchangeCode({
      request: requestWith(),
      urls,
      token: {
        grant_type: "authorization_code",
        code: Redacted.make(code),
        redirect_uri: redirect,
        client_id: client.clientId,
        code_verifier: Redacted.make(verifier),
      },
    });
  return { oauth, authorization, exchange };
});

const signIn = Effect.fnUntraced(function* (subject?: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const { credential } =
    subject === undefined
      ? yield* auth.issuePairingCredential()
      : yield* auth.createPairingLink({
          subject,
          scopes: AuthStandardClientScopes,
        });
  const { sessionToken } = yield* auth.createBrowserSession(credential, { deviceType: "desktop" });
  const { cookieName } = yield* SessionStore.SessionStore;
  return { request: requestWith({ cookie: `${cookieName}=${sessionToken}` }) };
});

/** Connects Claude as the owner would and answers with its token. */
const connectClaude = Effect.fnUntraced(function* (level: { readonly canComment?: boolean } = {}) {
  const { oauth, authorization, exchange } = yield* appSignIn();
  const { request } = yield* signIn();
  const approving = yield* oauth.approvingSession(request, authorization);
  const redirect = yield* oauth.approve({
    request,
    authorization,
    decision: {
      _tag: "browser-session",
      access: "read-only",
      csrfToken: approving?.csrfToken ?? "",
      ...level,
    },
  });
  const code = new URL(redirect).searchParams.get("code") ?? "";
  return { token: (yield* exchange(code)).access_token, reuse: exchange(code) };
});

it.effect("the owner lets Claude into a commons as itself, to read, until it is disconnected", () =>
  Effect.gen(function* () {
    yield* share;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const { token, reuse } = yield* connectClaude();
    const client = yield* authenticate(token);
    // Its own word for its name counts for nothing.
    expect(client).toMatchObject({
      access: "read-only",
      peerLink: false,
      commonsApp: { name: "Claude", canComment: false },
    });
    expect(store.linkSession(client.sessionId)).toBeUndefined();
    expect((yield* Effect.flip(reuse)).error).toBe("invalid_grant");
    yield* auth.revokeSession(client.sessionId);
    yield* Effect.flip(authenticate(token));
  }).pipe(Effect.provide(layer)),
);

it.effect("an app may comment only if the owner said so, also after a restart", () =>
  Effect.gen(function* () {
    yield* share;
    const { token } = yield* connectClaude({ canComment: true });
    const client = yield* authenticate(token);
    // Its session itself still only reads.
    expect(client).toMatchObject({
      access: "read-only",
      commonsApp: { name: "Claude", canComment: true },
    });
    const restarted = yield* Effect.map(
      Layer.build(
        Layer.fresh(
          MultiplayerStore.layer.pipe(
            Layer.provide(ProjectionStore.layer),
            Layer.provide(NodeCrypto.layer),
          ),
        ),
      ),
      Context.get(MultiplayerStore.MultiplayerStore),
    );
    expect(restarted.appSession(client.sessionId)).toEqual({ name: "Claude", canComment: true });
  }).pipe(Effect.provide(layer)),
);

it.effect("nobody but the owner lets an app into a commons, and no code does", () =>
  Effect.gen(function* () {
    yield* share;
    const { oauth, authorization } = yield* appSignIn();
    // The owner reads this name, so it is not the one the app sent.
    expect(authorization.client.name).toBe("Claude");
    const owner = yield* signIn();
    const csrfToken =
      (yield* oauth.approvingSession(owner.request, authorization))?.csrfToken ?? "missing";
    const member = yield* signIn(MultiplayerStore.memberSubject(alice));
    expect(yield* oauth.approvingSession(member.request, authorization)).toBeUndefined();
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    // The owner's phone or a script holds a token, and either could collect the sign-in itself.
    const { access_token: token } = yield* redeem(
      (yield* auth.issuePairingCredential()).credential,
    );
    const { cookieName } = yield* SessionStore.SessionStore;
    const scripts = [{ authorization: `Bearer ${token}` }, { cookie: `${cookieName}=${token}` }];
    for (const headers of scripts) {
      expect(yield* oauth.approvingSession(requestWith(headers), authorization)).toBeUndefined();
    }
    const { credential: code } = yield* auth.issuePairingCredential();
    const level = yield* auth.createPairingLink({ mcpApproval: "read-only" });
    const attempts = [
      // A member who got hold of the owner's token for this request.
      {
        request: member.request,
        decision: { _tag: "browser-session", access: "read-only", csrfToken },
      },
      {
        request: requestWith(),
        decision: { _tag: "browser-session", access: "read-only", csrfToken },
      },
      {
        request: requestWith({ authorization: `Bearer ${token}` }),
        decision: { _tag: "browser-session", access: "read-only", csrfToken },
      },
      {
        request: owner.request,
        decision: { _tag: "browser-session", access: "full-access", csrfToken },
      },
      {
        request: owner.request,
        decision: { _tag: "browser-session", access: "read-only", csrfToken: "x" },
      },
      { request: owner.request, decision: { _tag: "pairing-code", access: "read-only", code } },
      {
        request: owner.request,
        decision: { _tag: "pairing-code", access: "read-only", code: level.credential },
      },
    ] as const;
    for (const attempt of attempts) {
      const refused = yield* Effect.flip(oauth.approve({ ...attempt, authorization }));
      expect(refused).toBeInstanceOf(McpOAuth.McpOAuthPageError);
    }
  }).pipe(Effect.provide(layer)),
);

it.effect.each([
  "https://claude.ai.example.com/api/mcp/auth_callback",
  "https://claude.ai/api/mcp/auth_callback?next=1",
  "http://localhost/callback",
])("an app that collects its sign-in at %s is refused by a commons", (redirect) =>
  Effect.gen(function* () {
    yield* share;
    expect(yield* Effect.flip(appSignIn(redirect))).toBeInstanceOf(McpOAuth.McpOAuthPageError);
  }).pipe(Effect.provide(layer)),
);
