import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { AuthMcpTokenError } from "@t3tools/contracts/auth";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { sessionCookieNames } from "../auth/utils.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { FOLLOWER_TOOLS } from "../mcp/McpInvocationContext.ts";
import { BETA_PASS_PATH } from "@t3tools/shared/betaPass";
import { admitHostSession, BetaGate } from "./BetaGate.ts";
import {
  type AppBinding,
  hashLinkCode,
  type LinkBinding,
  memberOfSession,
  memberSubject,
  MultiplayerStore,
} from "./MultiplayerStore.ts";
import {
  bindFollowSession,
  followerOf,
  invitedId,
  invitedThreads,
  isInvited,
  isInvitedSession,
  takeFollowCode,
} from "./threadInvites.ts";

// How long an approved sign-in may take to collect its session; McpOAuth keeps its own code as long.
const APPROVAL_TTL_MS = 60_000;

const ASK_IN_APP =
  "This environment is a commons, which several people share. Add it in your own T3 Code app and let it link there, so work is started as you.";

/** Where Claude's hosted apps collect a sign-in. An app names itself, so only its address counts. */
const COMMONS_APPS: ReadonlyMap<string, string> = new Map([
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
]);
const ASK_OWNER =
  "Only the owner of this commons can connect an app. Open this page in a browser where you are signed in as its owner.";

const INVITED_ROUTES: ReadonlySet<string> = new Set([
  "/api/auth/session",
  BETA_PASS_PATH,
  "/api/auth/websocket-ticket",
  // Apps ask for a ticket by its use. The other uses stay closed.
  "/api/auth/websocket-ticket/rpc",
]);

/** The orchestration routes check a scope each, so a client there learns that it lacks one. */
const isInvitedRoute = (request: HttpServerRequest.HttpServerRequest) => {
  const path = request.url.split("?", 1)[0]!;
  return INVITED_ROUTES.has(path) || path.startsWith("/api/orchestration/");
};

const FollowerMessage = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("tools/call"),
    params: Schema.Struct({ name: Schema.Literals(FOLLOWER_TOOLS) }),
  }),
  Schema.Struct({
    method: Schema.Literals(["initialize", "notifications/initialized", "ping", "tools/list"]),
  }),
]);
const isFollowerMessage = Schema.is(FollowerMessage);

/** Several routes take a link's session. This one kind may use `/mcp`, and there two tools. */
const isFollowerRequest = (request: HttpServerRequest.HttpServerRequest) =>
  request.method === "POST" && request.url.split("?", 1)[0] === "/mcp"
    ? request.json.pipe(
        Effect.map((body) =>
          Array.isArray(body)
            ? body.length > 0 && body.every((message) => isFollowerMessage(message))
            : isFollowerMessage(body),
        ),
        Effect.orElseSucceed(() => false),
      )
    : Effect.succeed(false);

/** In a commons, only sessions a person's own link created may use `/mcp` or read threads. */
export const layerAuth = Layer.effect(
  EnvironmentAuth.EnvironmentAuth,
  Effect.gen(function* () {
    const base = yield* EnvironmentAuth.EnvironmentAuth;
    const store = yield* MultiplayerStore;
    const sql = yield* SqlClient.SqlClient;
    const refuse = (diagnostic: string) =>
      new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic });
    return EnvironmentAuth.EnvironmentAuth.of({
      ...base,
      // Not every route checks a scope, so someone invited gets past here only to those named.
      authenticateHttpRequest: Effect.fn("MemberLinks.authenticateHttpRequest")(
        function* (request) {
          const session = yield* base.authenticateHttpRequest(request);
          if (!isInvitedSession(session) || isInvitedRoute(request)) return session;
          return yield* refuse("Someone invited to single threads cannot use this route.");
        },
      ),
      authenticateWebSocketUpgrade: Effect.fn("MemberLinks.authenticateWebSocketUpgrade")(
        function* (request, use) {
          const session = yield* base.authenticateWebSocketUpgrade(request, use);
          if (!isInvitedSession(session) || use === "rpc") return session;
          return yield* refuse("Someone invited to single threads cannot open this stream.");
        },
      ),
      authenticateMcpClient: Effect.fn("MemberLinks.authenticateMcpClient")(
        function* (request, beforeRenewal) {
          const notFollowing = refuse("This link only follows threads its person was invited to.");
          const notLinked = refuse("The session does not belong to anyone in this commons.");
          let follower: MemberId | undefined;
          // Use extends a link's session, so everything that may refuse it comes first.
          const client = yield* base.authenticateMcpClient(
            request,
            Effect.fnUntraced(function* (sessionId) {
              if (beforeRenewal) yield* beforeRenewal(sessionId);
              follower = yield* followerOf(sql, sessionId).pipe(Effect.orDie);
              if (follower !== undefined) {
                const isLive = yield* isInvited(sql, follower).pipe(Effect.orDie);
                if (!isLive || !(yield* isFollowerRequest(request))) return yield* notFollowing;
              } else if (store.isShared() && store.appSession(sessionId) === undefined) {
                const link = store.linkSession(sessionId);
                if (!link || !(yield* store.isLinkActive(link))) return yield* notLinked;
              }
            }),
          );
          if (follower !== undefined) {
            if (!client.peerLink) return yield* notFollowing;
            const onlyThreads = yield* invitedThreads(sql, follower).pipe(Effect.orDie);
            return { ...client, onlyThreads };
          }
          if (!store.isShared()) return client;
          const commonsApp = store.appSession(client.sessionId);
          if ((commonsApp === undefined) !== client.peerLink) return yield* notLinked;
          return commonsApp === undefined
            ? client
            : { ...client, access: "read-only" as const, commonsApp };
        },
      ),
    });
  }),
);

/**
 * Carries who asked for a link code to the session it ends in, and refuses a sign-in without a
 * known person. An app on `COMMONS_APPS` reads as itself once the owner approved it, in a browser
 * signed in as the owner: a code will not do, since members can make codes that read.
 */
export const layerOAuth = Layer.effect(
  McpOAuth.McpOAuth,
  Effect.gen(function* () {
    const base = yield* McpOAuth.McpOAuth;
    const store = yield* MultiplayerStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const sql = yield* SqlClient.SqlClient;
    const gate = yield* BetaGate;
    const approved = new Map<string, { readonly link: LinkBinding; readonly expiresAt: number }>();
    /** The same for people invited to single threads, who link nothing but a follow. */
    const followers = new Map<string, { readonly id: string; readonly expiresAt: number }>();
    const apps = new Map<string, { readonly app: AppBinding; readonly expiresAt: number }>();
    const ownerApproval = Effect.fnUntraced(function* (
      request: HttpServerRequest.HttpServerRequest,
      authorization: McpOAuth.AuthorizationRequest,
    ) {
      // A browser's cookie wins over any other credential beside it, so its presence is enough.
      if (!request.cookies[sessionCookieNames(request, sessions).cookieName]) return undefined;
      const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
      return Option.isSome(session) &&
        session.value.method === "browser-session-cookie" &&
        memberOfSession(session.value) === OWNER_MEMBER_ID
        ? yield* base.approvingSession(request, authorization)
        : undefined;
    });
    const refused = new McpOAuth.McpOAuthPageError({ description: ASK_IN_APP });
    return McpOAuth.McpOAuth.of({
      ...base,
      validateAuthorization: Effect.fn("MemberLinks.validateAuthorization")(
        base.validateAuthorization,
        Effect.filterOrFail(
          (authorization) =>
            !store.isShared() ||
            authorization.client.peerLink ||
            COMMONS_APPS.has(authorization.redirectUri),
          () => refused,
        ),
        // Shown to the owner, so it cannot be what the app calls itself.
        Effect.map((authorization) => {
          const name = store.isShared() ? COMMONS_APPS.get(authorization.redirectUri) : undefined;
          return name === undefined || authorization.client.peerLink
            ? authorization
            : { ...authorization, client: { ...authorization.client, name } };
        }),
      ),
      approvingSession: Effect.fn("MemberLinks.approvingSession")(function* (request, input) {
        if (!store.isShared()) return yield* base.approvingSession(request, input);
        return input.client.peerLink ? undefined : yield* ownerApproval(request, input);
      }),
      approve: Effect.fn("MemberLinks.approve")(function* (input) {
        const { decision, authorization } = input;
        if (store.isShared() && !authorization.client.peerLink) {
          const name = COMMONS_APPS.get(authorization.redirectUri);
          if (
            name === undefined ||
            decision._tag !== "browser-session" ||
            decision.access !== "read-only" ||
            (yield* ownerApproval(input.request, authorization)) === undefined
          ) {
            return yield* new McpOAuth.McpOAuthPageError({ description: ASK_OWNER });
          }
          const redirect = yield* base.approve(input);
          const code = new URL(redirect).searchParams.get("code");
          if (code === null) return yield* refused;
          const now = yield* Clock.currentTimeMillis;
          for (const [known, entry] of apps) if (entry.expiresAt <= now) apps.delete(known);
          const app = { name, canComment: decision.canComment === true };
          apps.set(code, { app, expiresAt: now + APPROVAL_TTL_MS });
          return redirect;
        }
        if (decision._tag === "pairing-code") {
          // Asked before the code is spent, so it still works once its person is admitted.
          const codeHash = hashLinkCode(decision.code);
          const [asker] = yield* sql<{ person_id: string | null; member_id: string | null }>`
            SELECT person_id, NULL AS member_id FROM shared_thread_follow_codes
              WHERE code_hash = ${codeHash}
            UNION ALL SELECT NULL, member_id FROM shared_link_codes
              WHERE code_hash = ${codeHash}`.pipe(Effect.orDie);
          const { person_id: personId, member_id: memberId } = asker ?? {};
          const principal = personId
            ? invitedId(personId)
            : memberId && memberSubject(MemberId.make(memberId));
          if (principal && !(yield* gate.admits(principal))) return yield* refused;
        }
        const follower =
          decision._tag === "pairing-code"
            ? yield* takeFollowCode(sql, hashLinkCode(decision.code)).pipe(Effect.orDie)
            : undefined;
        if (follower !== undefined && decision._tag === "pairing-code") {
          if (!follower.isLive || !authorization.client.peerLink || decision.access !== "read-only")
            return yield* refused;
          // Their code is none of T3's, so one is made for the steps that follow and spent here.
          const { credential } = yield* auth
            .issuePairingCredential({ access: "read-only", purpose: "peer-link" })
            .pipe(Effect.mapError(() => refused));
          const redirect = yield* base.approve({
            ...input,
            decision: { ...decision, code: credential },
          });
          const code = new URL(redirect).searchParams.get("code");
          if (code === null) return yield* refused;
          const now = yield* Clock.currentTimeMillis;
          for (const [known, entry] of followers) {
            if (entry.expiresAt <= now) followers.delete(known);
          }
          // Longer than McpOAuth keeps its code, which would else become an ordinary link.
          followers.set(code, { id: follower.id, expiresAt: now + 10 * APPROVAL_TTL_MS });
          return redirect;
        }
        if (!store.isShared()) return yield* base.approve(input);
        if (decision._tag !== "pairing-code" || !authorization.client.peerLink) {
          return yield* refused;
        }
        const link = yield* store.takeLinkCode(hashLinkCode(decision.code));
        if (link === undefined || link.access !== decision.access) return yield* refused;
        const redirect = yield* base.approve(input);
        const code = new URL(redirect).searchParams.get("code");
        const now = yield* Clock.currentTimeMillis;
        for (const [known, entry] of approved) if (entry.expiresAt <= now) approved.delete(known);
        if (code !== null) approved.set(code, { link, expiresAt: now + APPROVAL_TTL_MS });
        return redirect;
      }),
      exchangeCode: Effect.fn("MemberLinks.exchangeCode")(function* (input) {
        const invalid = new AuthMcpTokenError({
          error: "invalid_grant",
          error_description: "The authorization code is invalid or expired.",
        });
        const code = input.token.code === undefined ? "" : Redacted.value(input.token.code);
        const follower = followers.get(code);
        if (follower !== undefined) {
          if (!(yield* gate.admits(follower.id))) return yield* invalid;
          followers.delete(code);
          const issued = yield* base.exchangeCode(input);
          const session = yield* sessions
            .verify(issued.access_token)
            .pipe(Effect.mapError(() => invalid));
          const end = auth.revokeSession(session.sessionId).pipe(Effect.ignore);
          yield* bindFollowSession(sql, session.sessionId, follower.id).pipe(
            Effect.tapError(() => end),
            Effect.mapError(() => invalid),
          );
          // Someone removed meanwhile was signed out before this session belonged to them.
          if (!(yield* isInvited(sql, follower.id).pipe(Effect.orDie))) {
            yield* end;
            return yield* invalid;
          }
          return issued;
        }
        if (!store.isShared()) return yield* base.exchangeCode(input);
        const app = apps.get(code);
        apps.delete(code);
        if (app !== undefined) {
          const issued = yield* base.exchangeCode(input);
          const session = yield* sessions
            .verify(issued.access_token)
            .pipe(Effect.mapError(() => invalid));
          const { expiresAt } = session;
          if (expiresAt !== undefined) {
            // It has no person to show a pass. The owner had one when they let it in.
            yield* admitHostSession({ sessionId: session.sessionId, expiresAt }).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
            );
          }
          // Last: until then `layerAuth` refuses it, and nobody can disconnect it and be outrun.
          yield* store.bindAppSession(session.sessionId, app.app);
          return issued;
        }
        const entry = approved.get(code);
        if (entry && !(yield* gate.admits(memberSubject(entry.link.memberId)))) {
          return yield* invalid;
        }
        approved.delete(code);
        if (
          entry === undefined ||
          entry.expiresAt <= (yield* Clock.currentTimeMillis) ||
          !(yield* store.isLinkActive(entry.link))
        ) {
          return yield* invalid;
        }
        const issued = yield* base.exchangeCode({
          ...input,
          memberLink: entry.link.memberId !== OWNER_MEMBER_ID,
        });
        const session = yield* sessions
          .verify(issued.access_token)
          .pipe(Effect.mapError(() => invalid));
        yield* store.bindLinkSession(session.sessionId, entry.link);
        // Someone removed meanwhile was signed out before this session belonged to them.
        if (!(yield* store.isLinkActive(entry.link))) {
          yield* auth.revokeSession(session.sessionId).pipe(Effect.ignore);
          return yield* invalid;
        }
        return issued;
      }),
    });
  }),
);

const SHARED_CANNOT_LINK =
  "This environment is a commons, so it cannot use other environments. Link the other way: from a person's own environment to this one.";

/** Turns links to other environments off while `isShared`; removing one still works. */
const oneWay = (base: PeerLinks.PeerLinks["Service"], isShared: () => boolean) => {
  const refuse = Effect.fail(
    new PeerLinkError({ reason: "disabled", message: SHARED_CANNOT_LINK }),
  );
  const unlessShared = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.suspend((): Effect.Effect<A, E | PeerLinkError> => (isShared() ? refuse : effect));
  return PeerLinks.PeerLinks.of({
    ...base,
    get disabled() {
      return isShared() ? SHARED_CANNOT_LINK : base.disabled;
    },
    link: Effect.fn("MemberLinks.link")(base.link, unlessShared),
    linkUnlessLinked: Effect.fn("MemberLinks.linkUnlessLinked")(
      base.linkUnlessLinked,
      unlessShared,
    ),
    resolve: Effect.fn("MemberLinks.resolve")(base.resolve, unlessShared),
    names: Effect.suspend(() => (isShared() ? Effect.succeed([]) : base.names)),
    // Listing would ask each peer whether it answers.
    list: Effect.suspend((): typeof base.list =>
      isShared()
        ? base.names.pipe(
            Effect.flatMap((names) =>
              Effect.forEach(names, ({ environmentId }) => base.get(environmentId)),
            ),
            Effect.map((links) =>
              links.flatMap((link) =>
                Option.isNone(link)
                  ? []
                  : [
                      {
                        ...link.value,
                        status: "unreachable" as const,
                        lastError: SHARED_CANNOT_LINK,
                      },
                    ],
              ),
            ),
          )
        : base.list,
    ),
  });
};

/** A commons never starts work in, or reads from, anyone's own. */
export const layerPeerLinks = Layer.effect(
  PeerLinks.PeerLinks,
  Effect.gen(function* () {
    const store = yield* MultiplayerStore;
    return oneWay(yield* PeerLinks.PeerLinks, store.isShared);
  }),
).pipe(Layer.provide(PeerLinks.layer));

/** The same for `t3 environment`, which opens the database without a server. */
export const layerPeerLinksCli = Layer.effect(
  PeerLinks.PeerLinks,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`
      SELECT 1 FROM sqlite_master WHERE name = 'shared_environment'`.pipe(Effect.orDie);
    const rows =
      tables.length === 0
        ? tables
        : yield* sql`SELECT 1 FROM shared_environment`.pipe(Effect.orDie);
    return oneWay(yield* PeerLinks.PeerLinks, () => rows.length > 0);
  }),
).pipe(Layer.provide(PeerLinks.layer));
