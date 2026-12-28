import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** One way: before each turn, `threadId`'s agent is told what is new in `sourceThreadId`. */
export const ThreadFollow = Schema.Struct({ threadId: ThreadId, sourceThreadId: ThreadId });
export type ThreadFollow = typeof ThreadFollow.Type;

/** The first event is a snapshot; follows then come and go one by one. */
export const ThreadFollowsEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), follows: Schema.Array(ThreadFollow) }),
  Schema.Struct({ type: Schema.Literal("followed"), follow: ThreadFollow }),
  Schema.Struct({ type: Schema.Literal("unfollowed"), follow: ThreadFollow }),
]);
export type ThreadFollowsEvent = typeof ThreadFollowsEvent.Type;

export const ThreadFollowSetInput = Schema.Struct({
  ...ThreadFollow.fields,
  following: Schema.Boolean,
});
export type ThreadFollowSetInput = typeof ThreadFollowSetInput.Type;

export class ThreadFollowError extends Schema.TaggedError<ThreadFollowError>()(
  "ThreadFollowError",
  { detail: TrimmedNonEmptyString },
) {
  override get message(): string {
    return this.detail;
  }
}
