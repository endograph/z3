import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import { forkParked } from "../serverActivation.ts";
import {
  estimateTokens,
  FOLLOW_TURN_TEXT,
  followTurnMessageId,
  prepareFollowedUpdates,
  textLimitOf,
} from "./followedUpdates.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadFollows from "./ThreadFollows.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const SWEEP_INTERVAL = "10 seconds";

/**
 * Starts a turn in a thread once the threads it follows have news and are quiet. What is due is
 * worked out from stored follows on every sweep, so a restart neither repeats a turn nor loses one.
 */
export class FollowTurns extends Context.Service<
  FollowTurns,
  {
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/FollowTurns") {}

const make = Effect.gen(function* () {
  const follows = yield* ThreadFollows.ThreadFollows;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  /** Threads that had no news, by the stamp that was looked at. */
  const withoutNews = new Map<ThreadId, string>();

  /** Nothing runs or waits in the thread, and its user has not put it away. */
  const isFree = Effect.fn("FollowTurns.isFree")(function* (threadId: ThreadId) {
    const shell = yield* projections.getThreadShell(threadId);
    const thread = shell === null ? null : yield* projections.findThread(threadId);
    if (shell === null || thread === null) return false;
    const now = yield* Clock.currentTimeMillis;
    return (
      shell.deletedAt === null &&
      shell.archivedAt === null &&
      shell.settledOverride !== "settled" &&
      shell.settledAt === null &&
      !ProjectionStore.isSnoozed(shell, now) &&
      !(thread.guestShare && Date.parse(thread.guestShare.expiresAt) > now) &&
      !(yield* follows.hasGuestLink(threadId)) &&
      shell.handoff === undefined &&
      shell.lineage.relationshipToParent !== "subagent" &&
      shell.activeRunId === null &&
      shell.activityRunStatus == null &&
      shell.status !== "queued" &&
      shell.pendingRuntimeRequest === null
    );
  });

  const isWorking = (threadId: ThreadId) =>
    Effect.map(
      projections.getThreadShell(threadId),
      (shell) =>
        shell !== null && shell.activeRunId !== null && shell.pendingRuntimeRequest === null,
    );

  const wake = Effect.fn("FollowTurns.wake")(function* (
    threadId: ThreadId,
    news: ReadonlyArray<ThreadFollows.FollowNews>,
  ) {
    const limits = yield* follows.limits(threadId);
    const through = news.reduce((latest, { at }) => (at > latest ? at : latest), "");
    const now = yield* Clock.currentTimeMillis;
    if (now - Date.parse(through) < limits.quietSeconds * 1_000) return;
    for (const { busy, sourceThreadId } of news) {
      if (busy ?? (yield* isWorking(sourceThreadId))) return;
    }
    if (!(yield* isFree(threadId))) return;
    const updates = yield* follows.pendingUpdates(threadId);
    const prepared = prepareFollowedUpdates(updates, "", textLimitOf(limits));
    const tokens = prepared === null ? null : estimateTokens(prepared.text);
    if (!(yield* follows.affords(threadId, tokens))) return;
    const sources = new Map(
      (prepared?.told ?? []).map(({ threadId: source, environment }) => [
        `${environment?.id} ${source}`,
        {
          threadId: source,
          ...(environment === undefined ? {} : { environmentId: environment.id }),
        },
      ]),
    );
    // The same news has the same ids, so a stop between the two writes starts no second turn.
    const key = `${threadId}:${through}`;
    const started = yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:follow-turn:${key}`),
        messageId: MessageId.make(followTurnMessageId(key)),
        threadId,
        text: FOLLOW_TURN_TEXT,
        notification: {
          source: { kind: "followed_threads" },
          outcome: "updated",
          summary:
            sources.size === 1
              ? "News in a followed thread"
              : `News in ${sources.size} followed threads`,
          threads: [...sources.values()],
        },
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      })
      .pipe(
        Effect.as(true),
        // Asking again for the same news would be refused again; the next turn still carries it.
        Effect.catch((cause) =>
          Effect.logWarning("A follow could not start a turn.", { threadId, cause }).pipe(
            Effect.as(false),
          ),
        ),
      );
    yield* follows.recordTurn(threadId, { through, tokens: started ? tokens : null });
  });

  const sweep = Effect.gen(function* () {
    for (const { threadId, stamp } of yield* follows.acting) {
      if (withoutNews.get(threadId) === stamp) continue;
      const news = yield* follows.news(threadId);
      if (news.length === 0) {
        withoutNews.set(threadId, stamp);
        continue;
      }
      withoutNews.delete(threadId);
      yield* wake(threadId, news).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("The news of a follow could not be checked.", { threadId, cause }),
        ),
      );
    }
  }).pipe(Effect.withSpan("FollowTurns.sweep"));

  return FollowTurns.of({
    sweep,
    start: forkParked(
      sweep.pipe(
        Effect.catchCause((cause) => Effect.logWarning("Follows could not be checked.", { cause })),
        Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
      ),
    ),
  });
});

export const layer = Layer.effect(FollowTurns, make);
