import {
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import {
  type FollowedNews,
  followedNewsByThread,
  followedNewsSummary,
  foldFollowReplies,
  mergeFollowedNews,
} from "./followedNews.ts";
import type { SharedTimelineEntry } from "./follows.ts";

const home = EnvironmentId.make("home");
const api = ThreadId.make("api");
const at = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

const item = (run: string, type: string, minute: number, fields: object = {}) =>
  ({
    sourceThreadId: ThreadId.make("mine"),
    item: {
      id: TurnItemId.make(`${run}:${type}:${minute}`),
      runId: RunId.make(run),
      type,
      startedAt: DateTime.makeUnsafe(at(minute)),
      ...fields,
    },
  }) as unknown as OrchestrationV2ProjectedTurnItem;
const wake = (run: string, minute: number) =>
  item(run, "notification", minute, {
    source: { kind: "followed_threads" },
    threads: [{ threadId: api }],
  });
const says = (run: string, minute: number, text: string) =>
  item(run, "assistant_message", minute, {
    text,
    messageId: MessageId.make(run),
    streaming: false,
  });
const ended = (id: string, status: OrchestrationV2Run["status"] = "completed") => ({
  id: RunId.make(id),
  status,
});
const heard = (id: string, minute: number, fields: Partial<SharedTimelineEntry> = {}) =>
  ({
    id,
    createdAt: at(minute),
    environmentId: home,
    threadId: api,
    title: "API changes",
    member: null,
    author: "agent",
    text: id,
    attachments: 0,
    activity: { type: "message" },
    activeRunId: null,
    ...fields,
  }) satisfies SharedTimelineEntry;

const runsLeft = (rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) => [
  ...new Set(rows.map((row) => row.item.runId)),
];

it("takes a turn out of the conversation only when news started it and it needed nothing", () => {
  const rows = [
    item("asked", "user_message", 1),
    says("asked", 2, "Done."),
    wake("quiet", 3),
    says("quiet", 4, "Nothing to do here."),
    wake("worked", 5),
    item("worked", "command_execution", 6),
    says("worked", 7, "Updated the form."),
    wake("asks", 8),
    says("asks", 9, "This breaks the form. Shall I change it?"),
    wake("failed", 10),
    says("failed", 11, "Hm."),
    wake("deferred", 12),
    item("deferred", "reasoning", 13, { deferredWork: {} }),
    says("deferred", 14, "Changed it."),
  ];
  const runs = ["asked", "quiet", "worked", "asks", "deferred"].map((id) => ended(id));
  const folded = foldFollowReplies(home, rows, [...runs, ended("failed", "failed")]);
  expect(runsLeft(folded.rows)).toEqual(["asked", "worked", "asks", "failed", "deferred"]);
  expect(folded.replies).toMatchObject([
    { text: "Nothing to do here.", createdAt: at(4), about: [{ threadId: api }] },
  ]);
  expect(foldFollowReplies(home, rows, [...runs, ended("failed", "failed")]).rows).toBe(
    folded.rows,
  );
});

it("keeps the opening of a turn that still runs, so it is not taken for more of the one before", () => {
  const rows = [says("asked", 2, "Done."), wake("quiet", 3), says("quiet", 4, "Nothing to do.")];
  const folded = foldFollowReplies(home, rows, [ended("asked"), ended("quiet", "running")]);
  expect(folded.rows).toEqual(rows.slice(0, 2));
});

it("keeps news in one line until something else happens, with work that goes on below it", () => {
  const { replies } = foldFollowReplies(
    home,
    [wake("quiet", 3), says("quiet", 4, "**Nothing** to do.")],
    [ended("quiet")],
  );
  const merged = mergeFollowedNews(
    [
      { id: "ask", at: at(1) },
      { id: "notice", at: at(6) },
      { id: "reply", at: at(7) },
      { id: "working", at: "working" },
    ],
    [
      heard("a", 2),
      heard("b", 5),
      heard("c", 8),
      heard("live", 0, {
        createdAt: "9999",
        text: "",
        activity: { type: "waiting" },
        activeRunId: RunId.make("live"),
      }),
    ],
    replies,
    {
      at: (row) => row.at,
      isNotice: (row) => row.id === "notice",
      toRow: (news: FollowedNews) => news,
    },
  );
  expect(merged.map((row) => ("items" in row ? row.items.map(({ id }) => id) : row.id))).toEqual([
    "ask",
    ["a", "follow-reply:quiet", "b"],
    "reply",
    ["c", "live"],
    "working",
  ]);
  const [first, last] = merged.filter((row) => "items" in row);
  const summary = (news: FollowedNews) => followedNewsSummary(news, (time) => time, mSource);
  expect(summary(first!)).toMatchObject({
    parts: ["API changes", "2 messages", at(5), "“Nothing to do.”"],
    status: null,
  });
  expect(summary(last!)).toMatchObject({ status: "waiting for you", needsYou: true });
});

it("keeps threads of the same id on different machines apart", () => {
  const news: FollowedNews = {
    id: "news",
    latestAt: at(3),
    items: [
      heard("a", 1),
      heard("b", 2, {
        environmentId: EnvironmentId.make("team"),
        title: "Checkout",
        member: { id: "sam" as never, name: "Sam" },
      }),
      { id: "both", createdAt: at(3), author: "here", text: "Fine.", about: [] },
    ],
  };
  const { threads, replies } = followedNewsByThread(news);
  expect(threads.map(({ messages }) => messages)).toEqual([1, 1]);
  expect(replies.map(({ id }) => id)).toEqual(["both"]);
  expect(followedNewsSummary(news, () => "now", mSource).parts.slice(0, 2)).toEqual([
    "2 followed threads",
    "2 messages",
  ]);
});
