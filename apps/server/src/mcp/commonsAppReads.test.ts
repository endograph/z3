import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadReadPage,
} from "@t3tools/contracts/orchestratorMcp";
import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { forCommonsApp, isCommonsAppCall } from "./commonsAppReads.ts";
import { isOfferedTo } from "./McpInvocationContext.ts";

const here = EnvironmentId.make("here");

const app = (canComment: boolean) =>
  ({
    sessionId: "s",
    label: "Claude",
    access: "read-only",
    commonsApp: { name: "Claude", canComment },
  }) as const;

it("an outside app in a commons gets its tools and nothing registered beside them", () => {
  const targets = [
    "t3_thread_read",
    "t3_thread_comment",
    "t3_thread_send",
    "t3_environment_read",
    "a_later_tool",
  ];
  const offered = (canComment: boolean) =>
    targets.filter((target) => isOfferedTo(app(canComment), target));
  const served = (canComment: boolean) =>
    targets.filter((target) => isCommonsAppCall(app(canComment), here, target, {}));
  expect(offered(false)).toEqual(["t3_thread_read"]);
  expect(served(false)).toEqual(["t3_thread_read"]);
  expect(offered(true)).toEqual(["t3_thread_read", "t3_thread_comment"]);
  expect(served(true)).toEqual(["t3_thread_read", "t3_thread_comment"]);
  const { commonsApp: _, ...other } = app(true);
  expect(targets.every((target) => isOfferedTo(other, target))).toBe(true);
});

it("reads messages here, and neither activity nor another environment", () => {
  const read = (params: object) => isCommonsAppCall(app(true), here, "t3_thread_read", params);
  expect(read({ threadId: "t" })).toBe(true);
  expect(read({ threadId: "t", view: "messages", environmentId: "here" })).toBe(true);
  expect(read({ threadId: "t", view: "activity" })).toBe(false);
  expect(read({ threadId: "t", environmentId: "elsewhere" })).toBe(false);
});

const thread = {
  threadId: "t",
  projectId: "p",
  title: "Plan",
  link: undefined,
  createdBy: "user",
  creationSource: "web",
  status: "running",
  latestRunId: "r",
  providerInstanceId: "codex",
  model: "m",
  runtimeMode: "full-access",
  settledAt: null,
  snoozedUntil: null,
  itemCount: 2,
  createdAt: "2026-12-29T00:00:00.000Z",
  updatedAt: "2026-12-29T00:00:00.000Z",
  branch: "SECRET",
  worktreePath: "/home/SECRET",
  pendingBackgroundTasks: [{ taskId: "b", kind: "command", description: "curl SECRET" }],
  delegatedFrom: { environmentId: "SECRET", threadId: "SECRET", title: "SECRET" },
  movedTo: { environmentId: "SECRET", threadId: "SECRET" },
  person: "Alice",
  addedLater: "SECRET",
};
const item = (itemId: string, type: string, text: string) => ({
  position: 0,
  itemId,
  runId: "r",
  type,
  text,
  commandInput: "SECRET",
  updatedAt: thread.updatedAt,
});
const encodeList = Schema.encodeUnknownSync(Schema.toCodecJson(OrchestratorMcpThreadListResult));
const encodeRead = Schema.encodeUnknownSync(Schema.toCodecJson(OrchestratorMcpThreadReadPage));

it("answers with messages and what names their threads, and still fits what the tools return", () => {
  const list = JSON.stringify(
    encodeList(
      forCommonsApp("t3_thread_list", {
        projectId: null,
        currentThreadId: null,
        nextCursor: null,
        total: 1,
        threads: [thread],
        addedLater: "SECRET",
      }),
    ),
  );
  const read = JSON.stringify(
    encodeRead(
      forCommonsApp("t3_thread_read", {
        thread,
        recentRuns: [{ runId: "SECRET" }],
        nextPosition: null,
        hasMore: false,
        // One item can be asked for by its id, whatever it is.
        items: [
          item("1", "user_message", "hi"),
          item("2", "command_execution", "SECRET"),
          item("3", "assistant_message", "hello"),
        ],
      }),
    ),
  );
  const found = JSON.stringify(
    forCommonsApp("t3_thread_search", {
      currentThreadId: null,
      matches: [{ threadId: "t", title: "Plan", source: "user", snippet: "hi", later: "SECRET" }],
    }),
  );
  for (const answer of [list, read, found]) {
    expect(answer).toContain("Plan");
    expect(answer).not.toContain("SECRET");
  }
  expect(read).toContain("Alice");
  expect(read).toContain("hi");
  expect(read).toContain("hello");
});

it("says nothing of an item that is no message, not even where it is", () => {
  expect(
    forCommonsApp("t3_thread_read", {
      thread,
      recentRuns: [],
      nextPosition: 41,
      hasMore: true,
      earlierPosition: 7,
      note: "Cut off",
      items: [item("2", "command_execution", "SECRET")],
    }),
  ).toMatchObject({ items: [], nextPosition: null, hasMore: false });
  const rest = forCommonsApp("t3_thread_read", {
    thread,
    recentRuns: [],
    nextPosition: 41,
    hasMore: true,
    items: [item("1", "user_message", "hi"), item("2", "proposed_plan", "First, a table")],
  });
  expect(rest).toMatchObject({ nextPosition: 41, hasMore: true });
  expect(JSON.stringify(rest)).toContain("First, a table");
});

it("gives nothing for an answer it has no rule for", () => {
  expect(forCommonsApp("t3_thread_list", { rows: [] })).toBeUndefined();
  expect(forCommonsApp("a_later_tool", { matches: [] })).toBeUndefined();
});
