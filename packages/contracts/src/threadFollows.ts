import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** One way: `threadId`'s agent is told what is new in `sourceThreadId`. */
export const ThreadFollow = Schema.Struct({
  threadId: ThreadId,
  sourceThreadId: ThreadId,
  /** The linked environment the source is in. Absent for this one. */
  sourceEnvironmentId: Schema.optionalKey(EnvironmentId),
});
export type ThreadFollow = typeof ThreadFollow.Type;

/**
 * `waiting` for the user to accept a source other people write in. Only `active` and `unreachable`
 * pass on news that arrived; otherwise it is kept until the follow is active again.
 */
export const ThreadFollowStatus = Schema.Literals([
  "active",
  "waiting",
  /** The linked environment does not answer, as when it sleeps. It is asked again. */
  "unreachable",
  /** The source thread was deleted there. */
  "deleted",
  /** The link to that environment ended or no longer allows reading. */
  "unlinked",
]);
export type ThreadFollowStatus = typeof ThreadFollowStatus.Type;

export const ThreadFollowState = Schema.Struct({
  ...ThreadFollow.fields,
  /** News there starts a turn here. Otherwise it waits for this thread's next turn. */
  act: Schema.Boolean,
  status: ThreadFollowStatus,
  /** What the source and its environment were last called, for one in a linked environment. */
  title: Schema.optionalKey(Schema.String),
  environment: Schema.optionalKey(Schema.String),
  /** Other people can write in the source's environment and not in this one. */
  othersWrite: Schema.optionalKey(Schema.Boolean),
});
export type ThreadFollowState = typeof ThreadFollowState.Type;

const ThreadFollowPause = Schema.Struct({ until: Schema.NullOr(IsoDateTime) });

/** What a thread's follows may start on their own, over any 24 hours. */
export const ThreadFollowLimits = Schema.Struct({
  /** Followed text automatic turns may read, in estimated tokens. */
  tokens: NonNegativeInt.check(Schema.isLessThanOrEqualTo(10_000_000)),
  /** Automatic turns. Each also rereads the conversation. */
  turns: NonNegativeInt.check(Schema.isLessThanOrEqualTo(1_000)),
  /** How long the followed thread must be quiet first. */
  quietSeconds: NonNegativeInt.check(Schema.isLessThanOrEqualTo(24 * 60 * 60)),
});
export type ThreadFollowLimits = typeof ThreadFollowLimits.Type;

export const DEFAULT_THREAD_FOLLOW_LIMITS: ThreadFollowLimits = {
  tokens: 50_000,
  turns: 20,
  quietSeconds: 120,
};

export const ThreadFollowBudget = Schema.Struct({
  threadId: ThreadId,
  limits: ThreadFollowLimits,
  usedTokens: NonNegativeInt,
  usedTurns: NonNegativeInt,
  /** Set while the budget holds automatic turns back; `until` is null when no wait frees enough. */
  paused: Schema.optionalKey(ThreadFollowPause),
});
export type ThreadFollowBudget = typeof ThreadFollowBudget.Type;

/** Clients ask for changes alongside states so older servers still send full snapshots. */
export const ThreadFollowsEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("graph"), follows: Schema.Array(ThreadFollowState) }),
  Schema.Struct({ type: Schema.Literal("updated"), follow: ThreadFollowState }),
  Schema.Struct({ type: Schema.Literal("budget"), budget: ThreadFollowBudget }),
  Schema.Struct({ type: Schema.Literal("pause"), paused: Schema.NullOr(ThreadFollowPause) }),
  Schema.Struct({ type: Schema.Literal("snapshot"), follows: Schema.Array(ThreadFollow) }),
  Schema.Struct({ type: Schema.Literal("followed"), follow: ThreadFollow }),
  Schema.Struct({ type: Schema.Literal("unfollowed"), follow: ThreadFollow }),
  Schema.Struct({
    type: Schema.Literal("states"),
    follows: Schema.Array(ThreadFollowState),
    budgets: Schema.Array(ThreadFollowBudget),
  }),
]);
export type ThreadFollowsEvent = typeof ThreadFollowsEvent.Type;

export const ThreadFollowsSubscribeInput = Schema.Struct({
  states: Schema.optionalKey(Schema.Boolean),
  changes: Schema.optionalKey(Schema.Boolean),
  /** Open only for a visible thread, after receiving a graph from this server. */
  budget: Schema.optionalKey(Schema.Struct({ threadId: ThreadId, pauseOnly: Schema.Boolean })),
});
export type ThreadFollowsSubscribeInput = typeof ThreadFollowsSubscribeInput.Type;

export const ThreadFollowSetInput = Schema.Struct({
  ...ThreadFollow.fields,
  following: Schema.Boolean,
  /** Left out, a new follow only tells and one that is there keeps its choice. */
  act: Schema.optionalKey(Schema.Boolean),
  /**
   * The user read what this follow of a thread other people write in means, with `act` as given;
   * left out, that it only tells. Never set for an agent.
   */
  accept: Schema.optionalKey(Schema.Literal(true)),
});
export type ThreadFollowSetInput = typeof ThreadFollowSetInput.Type;

export const ThreadFollowLimitsSetInput = Schema.Struct({
  threadId: ThreadId,
  limits: ThreadFollowLimits,
});
export type ThreadFollowLimitsSetInput = typeof ThreadFollowLimitsSetInput.Type;

export class ThreadFollowError extends Schema.TaggedError<ThreadFollowError>()(
  "ThreadFollowError",
  { detail: TrimmedNonEmptyString },
) {
  override get message(): string {
    return this.detail;
  }
}
