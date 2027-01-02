import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";

import {
  FOLLOW_TURN_STALE_NOTE,
  prepareFollowedUpdates,
  isFollowTurn,
  textLimitOf,
} from "./followedUpdates.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadFollows from "./ThreadFollows.ts";
import { prependToTurns } from "./turnContext.ts";

/** Tells a thread's agent what is new in the threads it follows, as its next turn starts. */
export const layer = Layer.effect(
  ProviderSessionManager.ProviderSessionManagerV2,
  Effect.gen(function* () {
    const base = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const follows = yield* ThreadFollows.ThreadFollows;
    const random = yield* SecureRandom.SecureRandom;

    const load = Effect.fn("FollowedThreadSessions.load")(function* ({
      appThread: { guestShare },
      threadId,
      message,
    }: ProviderAdapter.ProviderAdapterTurnInput) {
      const automatic = isFollowTurn(message.messageId);
      const nothing = automatic ? { text: FOLLOW_TURN_STALE_NOTE, sent: Effect.void } : null;
      // A guest reads this agent's replies and may see no other thread, so it hears nothing meanwhile.
      if (
        (guestShare && Date.parse(guestShare.expiresAt) > (yield* Clock.currentTimeMillis)) ||
        (yield* follows.hasGuestLink(threadId))
      ) {
        return nothing;
      }
      const updates = yield* follows.pendingUpdates(threadId);
      if (updates.length === 0) return nothing;
      const limit = automatic ? textLimitOf(yield* follows.limits(threadId)) : undefined;
      const id = yield* random.uuidV4().pipe(Effect.orDie);
      const news = prepareFollowedUpdates(updates, id, limit);
      if (news === null) return nothing;
      // What a budget cut off waits for the user's next message, which settles all there is: a long
      // backlog would else come up again with one after another.
      const settled = automatic
        ? [...news.told, ...updates.filter(({ text }) => text.trim() === "")]
        : updates;
      return { text: news.text, sent: follows.markDelivered(threadId, settled) };
    });
    const withUpdates = prependToTurns(() => load);

    return ProviderSessionManager.ProviderSessionManagerV2.of({
      ...base,
      open: Function.flow(base.open, Effect.map(withUpdates)),
    });
  }),
);
