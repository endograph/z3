import { PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { MultiplayerStore } from "./MultiplayerStore.ts";

const ASK_IN_APP =
  "This environment is a commons. Sign in through the app.";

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
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "The session does not belong to anyone in this commons.",
            });
          }),
        ),
      ),
    });
  }),
);

export const layerOAuth = Layer.effect(
  McpOAuth.McpOAuth,
  Effect.gen(function* () {
    const base = yield* McpOAuth.McpOAuth;
    const store = yield* MultiplayerStore;
    const refused = new McpOAuth.McpOAuthPageError({ description: ASK_IN_APP });
    return McpOAuth.McpOAuth.of({
      ...base,
      validateAuthorization: Effect.fn("MemberLinks.validateAuthorization")(
        base.validateAuthorization,
        Effect.filterOrFail(
          () => !store.isShared(),
          () => refused,
        ),
      ),
    });
  }),
);

const SHARED_CANNOT_LINK =
  "This environment is a commons, so it cannot use other environments.";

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
