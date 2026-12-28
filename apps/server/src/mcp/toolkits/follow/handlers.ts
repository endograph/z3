import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ThreadFollowError } from "@t3tools/contracts/threadFollows";
import * as Effect from "effect/Effect";

import { CurrentPerson } from "../../../multiplayer/CurrentPerson.ts";
import * as MultiplayerStore from "../../../multiplayer/MultiplayerStore.ts";
import * as SharedThreads from "../../../multiplayer/SharedThreads.ts";
import * as ThreadFollows from "../../../orchestration-v2/ThreadFollows.ts";
import * as LinkedFollows from "../../../peer/LinkedFollows.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { assertNotLinked, callerLinkOrigin } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertTargetWithinLimits,
  loadCaller,
  readCaller,
  readThread,
} from "../../threadAccess.ts";
import { FollowToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const refused = Effect.mapError(({ detail }: ThreadFollowError) => refuse(detail));

/** An agent cannot accept for its user, so it is told who can and that nothing arrives before. */
const ACCEPT_IN_APP =
  "The follow with status `waiting` is not active: other people can write there, so the user must accept it first. Tell them to open the follow menu of this thread in T3 Code and choose Review. You cannot accept for them, and nothing arrives until then.";

const followerThread = Effect.fn("FollowToolkit.followerThread")(function* (
  threadId: ThreadId | undefined,
) {
  const { thread } = yield* McpInvocationContext.McpInvocationContext;
  if (threadId === undefined && thread === undefined) {
    return yield* refuse(
      "To make your own thread follow one here, leave out environmentId and pass this environment as sourceEnvironmentId. To change another thread, pass its threadId.",
    );
  }
  return yield* readThread(threadId);
});

const listFollows = Effect.fn("FollowToolkit.list")(function* (threadId: ThreadId | undefined) {
  const { threads, projection } = yield* followerThread(threadId);
  const id = projection.thread.id;
  const personOf = yield* MultiplayerStore.personOfThread;
  const describe = Effect.fnUntraced(function* (other: ThreadId) {
    const shell = yield* threads.getThreadShell(other).pipe(Effect.orElseSucceed(() => null));
    const person = yield* personOf(other);
    return { threadId: other, title: shell?.title ?? "", ...(person === null ? {} : { person }) };
  });
  const { follows, budgets } = yield* (yield* ThreadFollows.ThreadFollows).states;
  const followed = follows.filter((follow) => follow.threadId === id);
  const budget = budgets.find((candidate) => candidate.threadId === id);
  return {
    threadId: id,
    follows: yield* Effect.forEach(followed, (follow) =>
      Effect.map(
        follow.sourceEnvironmentId === undefined
          ? describe(follow.sourceThreadId)
          : Effect.succeed({
              threadId: follow.sourceThreadId,
              title: follow.title ?? "",
              environmentId: follow.sourceEnvironmentId,
              environment: follow.environment,
            }),
        (source) => ({
          ...source,
          ...(follow.status === "active" ? {} : { status: follow.status }),
          startsTurns: follow.act,
        }),
      ),
    ),
    followedBy: yield* Effect.forEach(
      follows.filter(
        (follow) => follow.sourceThreadId === id && follow.sourceEnvironmentId === undefined,
      ),
      (follow) => describe(follow.threadId),
    ),
    ...(budget === undefined
      ? {}
      : {
          budget: {
            ...budget.limits,
            usedTokens: budget.usedTokens,
            usedTurns: budget.usedTurns,
            ...(budget.paused === undefined ? {} : { pausedUntil: budget.paused.until }),
          },
        }),
    ...(followed.some(({ status }) => status === "waiting") ? { next: ACCEPT_IN_APP } : {}),
  };
});

type FollowInput = {
  readonly action: "follow" | "unfollow" | "limit" | "list" | "join";
  readonly threadId?: ThreadId | undefined;
  readonly sourceThreadId?: ThreadId | undefined;
  readonly sourceEnvironmentId?: EnvironmentId | undefined;
  readonly startsTurns?: boolean | undefined;
  readonly budget?:
    | { readonly tokens?: number | undefined; readonly turns?: number | undefined }
    | undefined;
};

export const layer = McpToolAccess.toLayer(FollowToolkit, {
  t3_thread_follow: McpToolAccess.either(
    ({ action }: FollowInput) => action === "list",
    McpToolAccess.reads(({ threadId }: FollowInput) => listFollows(threadId)),
    McpToolAccess.writesThreads(
      ({ action, threadId }) => [action === "join" ? undefined : threadId],
      Effect.fn("FollowToolkit.write")(function* ({
        action,
        threadId,
        sourceThreadId,
        sourceEnvironmentId,
        startsTurns,
        budget,
      }) {
        const me = (yield* CurrentPerson)?.id ?? OWNER_MEMBER_ID;
        if (action === "join") {
          if (sourceThreadId === undefined) return yield* refuse("join needs sourceThreadId.");
          const caller = yield* loadCaller();
          const source = (yield* readThread(sourceThreadId)).projection.thread;
          // The new thread takes over this one's modes, so they must be the caller's to use.
          yield* assertTargetWithinLimits(caller.limits, source, caller.scope.client);
          const linkOrigin = callerLinkOrigin(caller);
          const joins = yield* SharedThreads.SharedThreadJoins;
          const own = yield* joins
            .join(source.id, me, {
              createdBy: "agent",
              creationSource: "mcp",
              ...(linkOrigin === undefined ? {} : { linkOrigin }),
            })
            .pipe(refused);
          return yield* listFollows(own);
        }
        const { projection } = yield* followerThread(threadId);
        const follower = projection.thread.id;
        const owns = yield* MultiplayerStore.ownsThread(me);
        if (owns !== undefined && !(yield* owns(follower))) {
          return yield* refuse(
            "That thread belongs to someone else. Only their own agents can choose what it follows. Use join to work beside it.",
          );
        }
        if (action === "limit") {
          if (budget?.tokens === undefined && budget?.turns === undefined) {
            return yield* refuse("limit needs budget, with tokens or turns.");
          }
          const follows = yield* ThreadFollows.ThreadFollows;
          const limits = yield* follows.limits(follower);
          const lower = {
            ...limits,
            tokens: budget.tokens ?? limits.tokens,
            turns: budget.turns ?? limits.turns,
          };
          if (lower.tokens > limits.tokens || lower.turns > limits.turns) {
            return yield* refuse(
              "Only the user can raise a follow budget, in the follow menu of the thread in T3 Code.",
            );
          }
          yield* follows.setLimits(follower, lower);
          return yield* listFollows(follower);
        }
        if (sourceThreadId === undefined) return yield* refuse(`${action} needs sourceThreadId.`);
        if (sourceEnvironmentId !== undefined) {
          yield* assertNotLinked(yield* readCaller(), "use this environment's links");
        }
        yield* (yield* LinkedFollows.LinkedFollows)
          .set({
            threadId: follower,
            sourceThreadId,
            ...(sourceEnvironmentId === undefined ? {} : { sourceEnvironmentId }),
            ...(startsTurns === undefined ? {} : { act: startsTurns }),
            following: action === "follow",
          })
          .pipe(refused);
        return yield* listFollows(follower);
      }),
    ),
  ),
});
