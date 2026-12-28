import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpThreadReadResult } from "@t3tools/contracts/orchestratorMcp";
import * as Predicate from "effect/Predicate";

/*
 * What the link of someone invited to single threads may ask: the messages of those threads, as
 * `LinkedFollows` reads them, and nothing of where the thread runs or what it belongs to.
 */

export const isFollowerRead = (
  threadIds: ReadonlyArray<ThreadId>,
  here: EnvironmentId,
  name: string,
  params: unknown,
) => {
  // Another environment is reached through this one's own links.
  if (
    Predicate.hasProperty(params, "environmentId") &&
    params.environmentId !== undefined &&
    params.environmentId !== here
  ) {
    return false;
  }
  if (name === "t3_sharing_read") return true;
  return (
    name === "t3_thread_read" &&
    Predicate.hasProperty(params, "threadId") &&
    threadIds.some((threadId) => threadId === params.threadId) &&
    Predicate.hasProperty(params, "view") &&
    params.view === "messages" &&
    !(Predicate.hasProperty(params, "itemId") && params.itemId !== undefined)
  );
};

const isThreadRead = (result: unknown): result is OrchestratorMcpThreadReadResult =>
  Predicate.hasProperty(result, "thread") && Predicate.hasProperty(result, "items");

export const forFollower = (result: unknown): unknown => {
  if (!isThreadRead(result)) return result;
  const { thread } = result;
  return {
    recentRuns: result.recentRuns,
    items: result.items.map(({ senderThreadId: _sender, ...item }) => item),
    nextPosition: result.nextPosition,
    hasMore: result.hasMore,
    ...(result.earlierPosition === undefined ? {} : { earlierPosition: result.earlierPosition }),
    thread: {
      threadId: thread.threadId,
      projectId: thread.projectId,
      title: thread.title,
      createdBy: thread.createdBy,
      creationSource: thread.creationSource,
      status: thread.status,
      latestRunId: thread.latestRunId,
      lastErrorClass: null,
      usageLimitResetAt: null,
      activeRunId: thread.activeRunId,
      providerInstanceId: thread.providerInstanceId,
      model: thread.model,
      runtimeMode: thread.runtimeMode,
      interactionMode: thread.interactionMode,
      linkedPullRequest: null,
      titleRegeneration: null,
      branch: null,
      worktreePath: null,
      parentThreadId: null,
      relationshipToParent: null,
      // Present but unset, it goes out as null, which the other side refuses.
      ...(thread.readOnly === undefined ? {} : { readOnly: thread.readOnly }),
      runCount: thread.runCount,
      itemCount: thread.itemCount,
      pendingRequestCount: thread.pendingRequestCount,
      archived: thread.archived,
      settled: thread.settled,
      settledAt: thread.settledAt,
      snoozed: false,
      snoozedUntil: null,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
    },
  } satisfies OrchestratorMcpThreadReadResult;
};
