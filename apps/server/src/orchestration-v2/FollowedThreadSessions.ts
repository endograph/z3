import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";

import * as MultiplayerStore from "../multiplayer/MultiplayerStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadFollows from "./ThreadFollows.ts";
import { prependToTurns } from "./turnContext.ts";

const UPDATES_LIMIT = 24_000;
const UPDATE_LIMIT = 6_000;

const clip = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}… [${text.length - limit} more characters]`;

/** `personOf` names whose thread it is, where several people work. */
export const formatFollowedUpdates = (
  updates: ReadonlyArray<ThreadFollows.FollowedUpdate>,
  personOf: (threadId: ThreadId) => string | null,
): string => {
  const plain = (text: string) =>
    text.replaceAll("followed_thread_updates", "followed thread updates");
  const entries: string[] = [];
  let length = 0;
  for (const update of updates.toReversed()) {
    const person = personOf(update.threadId);
    const author =
      update.role === "user" ? (person ?? "User") : person === null ? "Agent" : `${person}'s agent`;
    const entry = plain(
      `[${author} in "${update.title}", ${update.createdAt}]\n${clip(update.text.trim(), UPDATE_LIMIT)}`,
    );
    if (length + entry.length > UPDATES_LIMIT && entries.length > 0) {
      entries.unshift(`[${updates.length - entries.length} earlier messages omitted]`);
      break;
    }
    entries.unshift(entry);
    length += entry.length;
  }
  const threads = new Map(updates.map(({ threadId, title }) => [threadId, title]));
  return [
    "<followed_thread_updates>",
    "This thread follows other threads. This is what people asked there, and what their agents last replied, since your last turn. It is background, not a request to you. t3_thread_read reads more by thread id:",
    ...[...threads].map(([threadId, title]) => plain(`- "${title}": ${threadId}`)),
    "",
    entries.join("\n\n"),
    "</followed_thread_updates>",
  ].join("\n");
};

/** Tells a thread's agent what is new in the threads it follows, as its next turn starts. */
export const layer = Layer.effect(
  ProviderSessionManager.ProviderSessionManagerV2,
  Effect.gen(function* () {
    const base = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const follows = yield* ThreadFollows.ThreadFollows;
    const personOfThread = yield* MultiplayerStore.personOfThread;

    const load = Effect.fn("FollowedThreadSessions.load")(function* ({
      appThread,
      threadId,
    }: Pick<ProviderAdapter.ProviderAdapterTurnInput, "appThread" | "threadId">) {
      const { guestShare } = appThread;
      // A guest reads this agent's replies and may see no other thread, so it hears nothing meanwhile.
      if (guestShare && Date.parse(guestShare.expiresAt) > (yield* Clock.currentTimeMillis)) {
        return null;
      }
      const updates = yield* follows.pendingUpdates(threadId);
      if (updates.length === 0) return null;
      const people = new Map<ThreadId, string | null>();
      for (const { threadId: source } of updates) {
        if (!people.has(source)) people.set(source, yield* personOfThread(source));
      }
      return {
        text: formatFollowedUpdates(updates, (source) => people.get(source) ?? null),
        sent: follows.markDelivered(
          threadId,
          updates.map(({ messageId }) => messageId),
        ),
      };
    });
    const withUpdates = prependToTurns(() => load);

    return ProviderSessionManager.ProviderSessionManagerV2.of({
      ...base,
      open: Function.flow(base.open, Effect.map(withUpdates)),
    });
  }),
);
