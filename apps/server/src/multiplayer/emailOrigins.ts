import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

import * as ServerConfig from "../config.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import { canonicalHttpOrigin } from "./publicUrl.ts";

/** More addresses than the one a commons keeps. */
export const configuredEmailOrigins = Config.String("T3CODE_EMAIL_ORIGINS").pipe(
  Config.withDefault(""),
  Config.map((raw) =>
    raw
      .split(",")
      .map((value) => canonicalHttpOrigin(value.trim()))
      .filter((value) => value !== undefined),
  ),
);

/**
 * The addresses people may sign in at. Only whoever starts the server names them, never a request:
 * its headers are the visitor's to write.
 */
export const emailOrigins = Effect.gen(function* () {
  const store = yield* MultiplayerStore.MultiplayerStore;
  const own = store.isShared()
    ? store.publicOrigins()
    : (yield* ServerConfig.ServerConfig).publicUrl?.origins;
  const origins: ReadonlySet<string> = new Set([
    ...(own ?? []),
    ...(yield* configuredEmailOrigins),
  ]);
  return {
    origins,
    /** A commons whose owner has named no address, nor said that it has none. */
    isMissing: store.isShared() && own === undefined && origins.size === 0,
  };
});
