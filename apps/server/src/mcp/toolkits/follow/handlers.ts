import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ThreadFollowError } from "@t3tools/contracts/threadFollows";
import { ExecutionIdentity } from "@t3tools/shared/executionIdentity";
import * as Effect from "effect/Effect";

import * as MultiplayerStore from "../../../multiplayer/MultiplayerStore.ts";
import * as SharedThreads from "../../../multiplayer/SharedThreads.ts";
import * as ThreadFollows from "../../../orchestration-v2/ThreadFollows.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { callerLinkOrigin } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertTargetWithinLimits, loadCaller, readThread } from "../../threadAccess.ts";
import { FollowToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const refused = Effect.mapError(({ detail }: ThreadFollowError) => refuse(detail));

const followerThread = Effect.fn("FollowToolkit.followerThread")(function* (
  threadId: ThreadId | undefined,
) {
  const { thread } = yield* McpInvocationContext.McpInvocationContext;
  if (threadId === undefined && thread === undefined) {
    return yield* refuse(
      "Pass threadId: a thread there. Your own thread is in another environment, and a thread can only follow one in its own.",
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
  const all = yield* (yield* ThreadFollows.ThreadFollows).all;
  return {
    threadId: id,
    follows: yield* Effect.forEach(
      all.filter((follow) => follow.threadId === id),
      (follow) => describe(follow.sourceThreadId),
    ),
    followedBy: yield* Effect.forEach(
      all.filter((follow) => follow.sourceThreadId === id),
      (follow) => describe(follow.threadId),
    ),
  };
});

type FollowInput = {
  readonly action: "follow" | "unfollow" | "list" | "join";
  readonly threadId?: ThreadId | undefined;
  readonly sourceThreadId?: ThreadId | undefined;
};

export const layer = McpToolAccess.toLayer(FollowToolkit, {
  t3_thread_follow: McpToolAccess.either(
    ({ action }: FollowInput) => action === "list",
    McpToolAccess.reads(({ threadId }: FollowInput) => listFollows(threadId)),
    McpToolAccess.writesThreads(
      ({ action, threadId }) => [action === "join" ? undefined : threadId],
      Effect.fn("FollowToolkit.write")(function* ({ action, threadId, sourceThreadId }) {
        if (sourceThreadId === undefined) return yield* refuse(`${action} needs sourceThreadId.`);
        const me = MemberId.make((yield* ExecutionIdentity)?.memberId ?? OWNER_MEMBER_ID);
        if (action === "join") {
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
        const follow = { threadId: projection.thread.id, sourceThreadId };
        const owns = yield* MultiplayerStore.ownsThread(me);
        if (owns !== undefined && !(yield* owns(follow.threadId))) {
          return yield* refuse(
            "That thread belongs to someone else. Only their own agents can choose what it follows. Use join to work beside it.",
          );
        }
        const follows = yield* ThreadFollows.ThreadFollows;
        yield* action === "follow"
          ? follows.follow(follow).pipe(refused)
          : follows.unfollow(follow);
        return yield* listFollows(follow.threadId);
      }),
    ),
  ),
});
