import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestratorMcpThreadDetail,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadListRow,
  OrchestratorMcpThreadReadItem,
  OrchestratorMcpThreadReadPage,
} from "@t3tools/contracts/orchestratorMcp";
import * as Predicate from "effect/Predicate";
import * as Struct from "effect/Struct";

import { COMMENT_TOOL, isOfferedTo, type McpClientCaller } from "./McpInvocationContext.ts";

/*
 * What an outside app in a commons may ask: which threads there are, how they stand, and what
 * people and agents said in them. A search also finds a thread by its project, branch or pull
 * request, though the answer does not name them. Commands, their output and files stay out, unless a message quotes them.
 */

/** All kinds in the messages view, so a page of it loses nothing here. */
const MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "user_message",
  "assistant_message",
  "proposed_plan",
]);

export const isCommonsAppCall = (
  client: McpClientCaller,
  here: EnvironmentId,
  name: string,
  params: unknown,
): boolean => {
  if (!isOfferedTo(client, name)) return false;
  // Another environment is reached through this one's own links.
  if (
    Predicate.hasProperty(params, "environmentId") &&
    params.environmentId !== undefined &&
    params.environmentId !== here
  ) {
    return false;
  }
  return !(Predicate.hasProperty(params, "view") && params.view === "activity");
};

/** Named one by one, so a field added to a thread later stays inside until it is added here. */
const THREAD_FIELDS = [
  "threadId",
  "projectId",
  "title",
  "link",
  "createdBy",
  "creationSource",
  "status",
  "providerInstanceId",
  "model",
  "runtimeMode",
  "settled",
  "settledAt",
  "snoozed",
  "snoozedUntil",
  "itemCount",
  "createdAt",
  "updatedAt",
] as const;
const LISTED_FIELDS = [
  ...THREAD_FIELDS,
  "waitingForInput",
  "archivedAt",
] as const satisfies ReadonlyArray<keyof OrchestratorMcpThreadListRow>;
const READ_FIELDS = [...THREAD_FIELDS, "archived", "person"] as const satisfies ReadonlyArray<
  keyof OrchestratorMcpThreadDetail
>;
const MESSAGE_FIELDS = [
  "position",
  "itemId",
  "type",
  "messageId",
  "createdBy",
  "creationSource",
  "status",
  "text",
  "textTruncated",
  "nextTextOffset",
  "updatedAt",
] as const satisfies ReadonlyArray<keyof OrchestratorMcpThreadReadItem>;
const MATCH_FIELDS = [
  "threadId",
  "projectId",
  "title",
  "link",
  "source",
  "snippet",
  "messageCreatedAt",
] as const;

/** Unset fields stay out, since a present one goes out as null. */
const only = <T extends object, const K extends keyof T>(
  value: T,
  keys: ReadonlyArray<K>,
): Pick<T, K> =>
  Struct.pick(
    value,
    keys.filter((key) => value[key] !== undefined),
  );

const isList = (result: unknown): result is OrchestratorMcpThreadListResult =>
  Predicate.hasProperty(result, "threads") && Array.isArray(result.threads);
const isRead = (result: unknown): result is OrchestratorMcpThreadReadPage =>
  Predicate.hasProperty(result, "thread") &&
  Predicate.hasProperty(result, "items") &&
  Array.isArray(result.items);
const isSearch = (
  result: unknown,
): result is {
  readonly matches: ReadonlyArray<Record<(typeof MATCH_FIELDS)[number], unknown>>;
} => Predicate.hasProperty(result, "matches") && Array.isArray(result.matches);

/** Undefined for an answer it does not know, which the app must not get. */
export const forCommonsApp = (name: string, result: unknown): object | undefined => {
  if (name === COMMENT_TOOL && Predicate.hasProperty(result, "threadId")) {
    return { threadId: result.threadId };
  }
  if (name === "t3_thread_list" && isList(result)) {
    return {
      ...only(result, ["projectId", "currentThreadId", "nextCursor", "total"]),
      threads: result.threads.map((thread) => only(thread, LISTED_FIELDS)),
    };
  }
  if (name === "t3_thread_search" && isSearch(result)) {
    return { matches: result.matches.map((match) => only(match, MATCH_FIELDS)) };
  }
  if (name === "t3_thread_read" && isRead(result)) {
    const messages = result.items.filter((item) => MESSAGE_TYPES.has(item.type));
    return {
      // Only reading one item by its id finds another kind. Its place and length stay out too.
      ...(messages.length < result.items.length
        ? { nextPosition: null, hasMore: false }
        : only(result, ["nextPosition", "hasMore", "earlierPosition", "note"])),
      thread: only(result.thread, READ_FIELDS),
      recentRuns: [],
      items: messages.map((item) => ({ ...only(item, MESSAGE_FIELDS), runId: null })),
    };
  }
  return undefined;
};
