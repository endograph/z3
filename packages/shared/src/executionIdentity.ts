import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** The person a fiber works for in a shared environment. Read when used: every field can change. */
export interface ExecutionAccount {
  readonly memberId: string;
  /** Who the work belongs to, for messages. */
  readonly label: string;
  /**
   * The folder their commands get as HOME. Null refuses to start anything; undefined runs as the
   * server itself, which only happens in a personal environment.
   */
  readonly home: string | null | undefined;
  /** Why `home` is null, when the host is to blame. */
  readonly problem?: string | undefined;
  /** Logins saved in Settings or the server's environment are the owner's. */
  readonly isOwner: boolean;
}

/** Undefined is the server itself, which is all a personal environment ever sees. */
export const ExecutionIdentity = Context.Reference<ExecutionAccount | undefined>(
  "@t3tools/shared/ExecutionIdentity",
  { defaultValue: () => undefined },
);

/** The thread this fiber works for, to name it in processes that do not name one themselves. */
export const ExecutionThread = Context.Reference<string | undefined>(
  "@t3tools/shared/ExecutionThread",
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

/** Why a login T3 Code itself keeps is refused to anyone but the owner. */
export const ownerLoginDetail = (provider: string) =>
  `${provider} uses the login of this environment's owner here, so it cannot work for anyone else. Choose another provider.`;

/** Keeps what one person's CLI answered away from another's; empty for the server's own. */
export const executionCacheKey = Effect.map(ExecutionIdentity, (account) =>
  account === undefined || account.home === undefined
    ? ""
    : `as:${account.home === null ? "nobody" : account.memberId}`,
);
