import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { AuthMcpTokenError } from "@t3tools/contracts/auth";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  hashLinkCode,
  type LinkBinding,
  memberSubject,
  MultiplayerStore,
} from "./MultiplayerStore.ts";

// How long an approved sign-in may take to collect its session; McpOAuth keeps its own code as long.
const APPROVAL_TTL_MS = 60_000;

const ASK_IN_APP =
  "This environment is a commons, which several people share. Add it in your own T3 Code app and let it link there, so work is started as you.";

/** In a commons, only sessions a person's own link created may use `/mcp` or read threads. */
export const layerAuth = Layer.effect(
  EnvironmentAuth.EnvironmentAuth,
  Effect.gen(function* () {
    const base = yield* EnvironmentAuth.EnvironmentAuth;
    const store = yield* MultiplayerStore;
    return EnvironmentAuth.EnvironmentAuth.of({
      ...base,
      authenticateMcpClient: Effect.fn("MemberLinks.authenticateMcpClient")(
        base.authenticateMcpClient,
        Effect.flatMap(
          Effect.fnUntraced(function* (client) {
            if (!store.isShared()) return client;
            const link = store.linkSession(client.sessionId);
            if (client.peerLink && link && (yield* store.isActive(link.memberId))) return client;
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "The session does not belong to anyone in this commons.",
            });
          }),
        ),
      ),
    });
  }),
);

/**
 * Carries who asked for a link code through the sign-in that redeems it, to the session it ends
 * in. T3's own checks of the code, its access and its client stay as they are; a sign-in without a
 * known person behind it is refused.
 */
export const layerOAuth = Layer.effect(
  McpOAuth.McpOAuth,
  Effect.gen(function* () {
    const base = yield* McpOAuth.McpOAuth;
    const store = yield* MultiplayerStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const approved = new Map<string, { readonly link: LinkBinding; readonly expiresAt: number }>();
    const refused = new McpOAuth.McpOAuthPageError({ description: ASK_IN_APP });
    return McpOAuth.McpOAuth.of({
      ...base,
      validateAuthorization: Effect.fn("MemberLinks.validateAuthorization")(
        base.validateAuthorization,
        Effect.filterOrFail(
          (authorization) => !store.isShared() || authorization.client.peerLink,
          () => refused,
        ),
      ),
      approvingSession: Effect.fn("MemberLinks.approvingSession")(function* (request, input) {
        return store.isShared() ? undefined : yield* base.approvingSession(request, input);
      }),
      approve: Effect.fn("MemberLinks.approve")(function* (input) {
        if (!store.isShared()) return yield* base.approve(input);
        const { decision, authorization } = input;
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
        if (!store.isShared()) return yield* base.exchangeCode(input);
        const invalid = new AuthMcpTokenError({
          error: "invalid_grant",
          error_description: "The authorization code is invalid or expired.",
        });
        const code = input.token.code === undefined ? "" : Redacted.value(input.token.code);
        const entry = approved.get(code);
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
