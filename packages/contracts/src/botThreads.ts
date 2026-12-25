import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import type { ThreadTag } from "./threadTags.ts";

/**
 * foxnet first-class bots: threads tagged `bot` (or legacy unmigrated `group:bots`) appear in the
 * dedicated Bots section (Status mode on desktop, frosted header + modal layer on Z3 mobile).
 */
export const BOT_THREAD_TAG = "bot" as ThreadTag;

/** Legacy sidebar-groups tag recognized as a bot and auto-migrated to `BOT_THREAD_TAG`. */
export const LEGACY_BOTS_GROUP_TAG = "group:bots" as ThreadTag;

export interface BotTagChange {
  readonly tag: ThreadTag;
  readonly tagged: boolean;
}

export function isBotThreadTag(tag: string): boolean {
  return tag === BOT_THREAD_TAG;
}

export function hasBotThreadTag(tags: ReadonlyArray<string> | null | undefined): boolean {
  return (tags ?? []).some(isBotThreadTag);
}

export function hasLegacyBotsGroupTag(tags: ReadonlyArray<string> | null | undefined): boolean {
  return (tags ?? []).includes(LEGACY_BOTS_GROUP_TAG);
}

/** True when a thread is a bot: either the first-class `bot` tag or legacy unmigrated `group:bots`. */
export function isBotThread(tags: ReadonlyArray<string> | null | undefined): boolean {
  return hasBotThreadTag(tags) || hasLegacyBotsGroupTag(tags);
}

/**
 * Tag writes to mark or unmark a thread as a bot.
 * Marking adds `bot` first (so the thread never flickers out of Bots mid-write) and clears legacy
 * `group:bots` if present. Unmarking clears `bot` and legacy `group:bots`.
 */
export function planBotTagChanges(
  tags: ReadonlyArray<string> | null | undefined,
  isBot: boolean,
): BotTagChange[] {
  const changes: BotTagChange[] = [];
  if (isBot) {
    if (!hasBotThreadTag(tags)) {
      changes.push({ tag: BOT_THREAD_TAG, tagged: true });
    }
    if (hasLegacyBotsGroupTag(tags)) {
      changes.push({ tag: LEGACY_BOTS_GROUP_TAG, tagged: false });
    }
    return changes;
  }
  if (hasBotThreadTag(tags)) {
    changes.push({ tag: BOT_THREAD_TAG, tagged: false });
  }
  if (hasLegacyBotsGroupTag(tags)) {
    changes.push({ tag: LEGACY_BOTS_GROUP_TAG, tagged: false });
  }
  return changes;
}

export const ThreadSummarizeStatusInput = Schema.Struct({
  threadId: ThreadId,
  force: Schema.optional(Schema.Boolean),
  /** Return live deterministic `currentActivity` plus any cached summaries without calling the text model. */
  cacheOnly: Schema.optional(Schema.Boolean),
});
export type ThreadSummarizeStatusInput = typeof ThreadSummarizeStatusInput.Type;

export const ThreadSummarizeStatusResult = Schema.Struct({
  /** Fallback combined summary (`recentSummary ?? finalResponseSummary ?? ""`). */
  summary: Schema.String,
  /** Text-model summary of recent work across the last ~3 runs / 10 messages. */
  recentSummary: Schema.NullOr(Schema.String),
  /** Deterministic 1-line live readout of the current active turn item (e.g. `Running bun test`). */
  currentActivity: Schema.NullOr(Schema.String),
  /** 1-line text-model summary of the latest completed response, cached permanently per completed run/message. */
  finalResponseSummary: Schema.NullOr(Schema.String),
  /** Immutable key for `finalResponseSummary` (`threadId:runId:messageId`), null when working or no reply. */
  completedResponseKey: Schema.NullOr(Schema.String),
  /** True when calling again without `cacheOnly` will invoke the text model to fill missing/stale summaries. */
  needsGeneration: Schema.Boolean,
  fingerprint: Schema.String,
  generatedAt: Schema.String,
});
export type ThreadSummarizeStatusResult = typeof ThreadSummarizeStatusResult.Type;

export class ThreadSummarizeStatusError extends Schema.TaggedError<ThreadSummarizeStatusError>()(
  "ThreadSummarizeStatusError",
  {
    message: Schema.String,
  },
) {}
