import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { MCP_PEER_LINK_SOFTWARE_ID } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MemberLinks from "./MemberLinks.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";

const layer = MemberLinks.layerOAuth.pipe(
  Layer.provide(McpOAuth.layer),
  Layer.provideMerge(MemberLinks.layerAuth),
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provideMerge(MultiplayerStore.layer.pipe(Layer.provide(ProjectionStore.layer))),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(Sqlite.layerMemory),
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
  yield* store.share({ name: "Olive", osUser: "olive" }, "services", {
    environment: null,
    accounts: new Map(),
  });
  yield* store.saveMember({ id: alice, name: "Alice", osUser: "alice", removed: false });
});

const linkCode = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return (yield* auth.issuePairingCredential({ access: link.access, purpose: "peer-link" }))
    .credential;
});

const approveWith = Effect.fnUntraced(function* (
  code: string,
  software: string | undefined = MCP_PEER_LINK_SOFTWARE_ID,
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
    decision: { _tag: "pairing-code", code, access: link.access },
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

    yield* store.saveMember({ id: alice, name: "Alice", osUser: "alice", removed: true });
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
    yield* store.saveMember({ id: alice, name: "Alice", osUser: "alice", removed: true });
    const error = yield* Effect.flip(exchange);
    expect(error.error).toBe("invalid_grant");
  }).pipe(Effect.provide(layer)),
);

it.effect("sharing locks out links and apps connected before it", () =>
  Effect.gen(function* () {
    const store = yield* MultiplayerStore.MultiplayerStore;
    const issued = yield* (yield* approveWith(yield* linkCode)).exchange;
    expect((yield* authenticate(issued.access_token)).peerLink).toBe(true);
    expect(store.member(OWNER_MEMBER_ID)).toBeUndefined();

    yield* share;
    yield* Effect.flip(authenticate(issued.access_token));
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
    yield* store.claimThread({
      threadId: ownerThread,
      conversationId: ownerThread,
      memberId: OWNER_MEMBER_ID,
    });
    yield* store.claimThread({ threadId: ownThread, conversationId: ownThread, memberId: alice });
    expect(yield* listFor("custom-cli-subject")).toEqual(shares);
    expect(yield* listFor(MultiplayerStore.memberSubject(alice))).toEqual([ownLink]);
    expect(yield* listFor("mcp-client")).toEqual([]);
  }).pipe(Effect.provide(layer)),
);
