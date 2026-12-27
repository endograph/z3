import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** The person a fiber works for in a shared environment. Read when used: both fields can change. */
export interface ExecutionAccount {
  readonly memberId: string;
  /** Who the work belongs to, for messages. */
  readonly label: string;
  /**
   * Linux account commands run as. Null refuses to start anything; undefined runs as the server,
   * which only the environment's owner may have.
   */
  readonly osUser: string | null | undefined;
  /** Why `osUser` is null, when the host is to blame. */
  readonly problem?: string | undefined;
  /** Logins saved in Settings or the server's environment are the owner's. */
  readonly isOwner: boolean;
}

/** Undefined is the server itself, which is all a personal environment ever sees. */
export const ExecutionIdentity = Context.Reference<ExecutionAccount | undefined>(
  "@t3tools/shared/ExecutionIdentity",
  { defaultValue: () => undefined },
);

export const runAs =
  (account: ExecutionAccount | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, ExecutionIdentity, account);

/** Whether this fiber may use a login that belongs to the environment rather than to a person. */
export const usesEnvironmentLogins = Effect.map(
  ExecutionIdentity,
  (account) => account === undefined || account.isOwner,
);

/** Keeps what one account's CLI answered away from another's; empty for the server's own. */
export const executionCacheKey = Effect.map(ExecutionIdentity, (account) =>
  account === undefined || account.osUser === undefined ? "" : `as:${account.osUser ?? "nobody"}`,
);
