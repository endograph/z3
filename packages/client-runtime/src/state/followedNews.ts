import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { msg, part, plural, type M } from "gt-i18n";

import { threadKey } from "./entities.ts";
import type { SharedTimelineEntry } from "./follows.ts";

type Row = OrchestrationV2ProjectedTurnItem;

/** What this thread's own agent said about news when that called for no work. */
export interface FollowReply {
  readonly id: string;
  readonly createdAt: string;
  readonly author: "here";
  readonly text: string;
  /** The threads the news came from. */
  readonly about: ReadonlyArray<ScopedThreadRef>;
}

export type FollowedNewsItem = SharedTimelineEntry | FollowReply;

/** Everything followed threads brought with nothing else in between: one line of the timeline. */
export interface FollowedNews {
  readonly id: string;
  /** When the newest of it came; null while a followed agent works and has said nothing. */
  readonly latestAt: string | null;
  readonly items: ReadonlyArray<FollowedNewsItem>;
}

const ENDED_BADLY: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);
const SAYING: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "notification",
  "assistant_message",
  "reasoning",
  "checkpoint",
]);
const ASKS = /[?？؟][\s*_)"'”’»]*$/;

export const isFollowNotice = (item: OrchestrationV2TurnItem | undefined): boolean =>
  item?.type === "notification" && item.source.kind === "followed_threads";

const folded = new WeakMap<
  ReadonlyArray<Row>,
  { readonly key: string; readonly rows: ReadonlyArray<Row> }
>();
const NO_REPLIES: ReadonlyArray<FollowReply> = [];

/**
 * Takes turns that news started and that needed nothing out of the conversation. A turn that used
 * a tool, asked, or did not end well stays, as does one whose work the server left out.
 */
export function foldFollowReplies(
  environmentId: EnvironmentId,
  rows: ReadonlyArray<Row>,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>,
): { readonly rows: ReadonlyArray<Row>; readonly replies: ReadonlyArray<FollowReply> } {
  const quiet = new Map<RunId, { about: FollowReply["about"]; reply: Row | null }>();
  for (const { item } of rows) {
    if (item.type !== "notification" || !isFollowNotice(item) || item.runId === null) continue;
    quiet.set(item.runId, {
      about: (item.threads ?? []).map((thread) => ({
        environmentId: thread.environmentId ?? environmentId,
        threadId: thread.threadId,
      })),
      reply: null,
    });
  }
  if (quiet.size === 0) return { rows, replies: NO_REPLIES };
  const active = new Set<RunId>();
  for (const { id, status } of runs) {
    if (ENDED_BADLY.has(status)) quiet.delete(id);
    else if (status !== "completed") active.add(id);
  }
  for (const row of rows) {
    const { item } = row;
    const run = item.runId === null ? undefined : quiet.get(item.runId);
    if (run === undefined) continue;
    if (
      !SAYING.has(item.type) ||
      item.deferredWork !== undefined ||
      (item.type === "notification" && !isFollowNotice(item))
    ) {
      quiet.delete(item.runId!);
    } else if (item.type === "assistant_message" && item.text.trim() !== "") {
      run.reply = row;
    }
  }
  const replies: FollowReply[] = [];
  for (const [runId, { about, reply }] of quiet) {
    const item = reply?.item;
    if (item?.type !== "assistant_message" || item.streaming) continue;
    if (ASKS.test(item.text) || (item.attachments?.length ?? 0) > 0) {
      quiet.delete(runId);
      continue;
    }
    replies.push({
      id: `follow-reply:${item.messageId}`,
      createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
      author: "here",
      text: item.text,
      about,
    });
  }
  if (quiet.size === 0) return { rows, replies: NO_REPLIES };
  // The same rows again keep the timeline from being worked out anew.
  const key = [...quiet.keys()].map((id) => `${id}${active.has(id) ? "+" : ""}`).join("\n");
  let known = folded.get(rows);
  if (known?.key !== key) {
    known = {
      key,
      rows: rows.filter(
        ({ item }) =>
          item.runId === null ||
          !quiet.has(item.runId) ||
          // Without its opening, a turn that still runs would pass for more of the one before it.
          (active.has(item.runId) && isFollowNotice(item)),
      ),
    };
    folded.set(rows, known);
  }
  return { rows: known.rows, replies };
}

const isLive = (item: FollowedNewsItem) => item.author !== "here" && item.activeRunId !== null;

const newsOf = (items: ReadonlyArray<FollowedNewsItem>): FollowedNews => ({
  id: `followed:${items[0]!.id}`,
  latestAt: items.findLast((item) => !isLive(item))?.createdAt ?? null,
  items,
});

/**
 * Places news among a timeline's rows by time, as one line wherever nothing stands between it.
 * `at` is null for a row without a time and "working" for the thread's own activity, which stays
 * below all of it.
 */
export function mergeFollowedNews<R, N>(
  rows: ReadonlyArray<R>,
  entries: ReadonlyArray<SharedTimelineEntry>,
  replies: ReadonlyArray<FollowReply>,
  options: {
    readonly at: (row: R) => string | null;
    /** The notice a turn opens with. The line above it already says so. */
    readonly isNotice: (row: R) => boolean;
    readonly toRow: (news: FollowedNews) => N;
  },
): ReadonlyArray<R | N> {
  if (entries.length === 0 && replies.length === 0) return rows;
  const items: ReadonlyArray<FollowedNewsItem> =
    replies.length === 0
      ? entries
      : [...entries, ...replies].sort((left, right) =>
          left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0,
        );
  const merged: Array<R | N> = [];
  let waiting: FollowedNewsItem[] = [];
  let next = 0;
  let toldBefore = false;
  const flush = () => {
    if (waiting.length === 0) return;
    merged.push(options.toRow(newsOf(waiting)));
    waiting = [];
    toldBefore = true;
  };
  for (const row of rows) {
    const at = options.at(row);
    while (at !== null && next < items.length && (at === "working" || items[next]!.createdAt < at))
      waiting.push(items[next++]!);
    if ((toldBefore || waiting.length > 0) && options.isNotice(row)) continue;
    flush();
    merged.push(row);
  }
  while (next < items.length) waiting.push(items[next++]!);
  flush();
  return merged;
}

const sameItem = (left: FollowedNewsItem, right: FollowedNewsItem) => {
  if (left.id !== right.id || left.createdAt !== right.createdAt || left.text !== right.text)
    return false;
  if (left.author === "here" || right.author === "here") return left.author === right.author;
  return (
    left.title === right.title &&
    left.member?.name === right.member?.name &&
    left.activeRunId === right.activeRunId &&
    left.activity.type === right.activity.type &&
    (left.activity.type !== "working" ||
      (right.activity.type === "working" && left.activity.detail === right.activity.detail))
  );
};

/** Every update of a followed thread rebuilds its entries, mostly to the same ones. */
export const sameFollowedNews = (left: FollowedNews, right: FollowedNews) =>
  left.latestAt === right.latestAt &&
  left.items.length === right.items.length &&
  left.items.every((item, index) => sameItem(item, right.items[index]!));

/** Markdown as the start of one line. */
const followedPreview = (text: string) =>
  text
    .slice(0, 400)
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.|```\S*)\s+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`+/g, "")
    .replace(/\s+/g, " ")
    .trim();

export interface FollowedThreadNews {
  readonly key: string;
  readonly thread: SharedTimelineEntry;
  readonly items: ReadonlyArray<FollowedNewsItem>;
  readonly messages: number;
}

const isMessage = (item: FollowedNewsItem) =>
  item.author !== "here" && !isLive(item) && (item.text !== "" || item.attachments > 0);

/** The news by thread, for the unfolded line, and the replies that are about no single one. */
export function followedNewsByThread({ items }: FollowedNews): {
  readonly threads: ReadonlyArray<FollowedThreadNews>;
  readonly replies: ReadonlyArray<FollowReply>;
} {
  const threads = new Map<
    string,
    { key: string; thread: SharedTimelineEntry; items: FollowedNewsItem[] }
  >();
  for (const item of items) {
    if (item.author === "here") continue;
    const key = threadKey(item);
    if (!threads.has(key)) threads.set(key, { key, thread: item, items: [] });
  }
  const only = threads.size === 1 ? threads.values().next().value : undefined;
  const replies: FollowReply[] = [];
  for (const item of items) {
    const key =
      item.author !== "here"
        ? threadKey(item)
        : item.about.length === 1
          ? threadKey(item.about[0]!)
          : null;
    const group = (key === null ? undefined : threads.get(key)) ?? only;
    if (group !== undefined) group.items.push(item);
    else if (item.author === "here") replies.push(item);
  }
  return {
    threads: [...threads.values()].map((group) => ({
      ...group,
      messages: group.items.filter(isMessage).length,
    })),
    replies,
  };
}

export const followedThreadName = ({ member, title }: SharedTimelineEntry) =>
  member === null ? title : `${member.name} · ${title}`;

export const followedMessageCount = (count: number, m: M) =>
  m(
    msg`${plural(
      { count },
      { one: part`${{ count }} message`, other: part`${{ count }} messages` },
    )}`,
  );

/** What the folded line says, in order. `needsYou` when a followed agent waits for this person. */
export function followedNewsSummary(
  news: FollowedNews,
  formatTime: (at: string) => string,
  m: M,
): { readonly parts: ReadonlyArray<string>; readonly status: string | null; needsYou: boolean } {
  const { threads } = followedNewsByThread(news);
  const messages = threads.reduce((sum, thread) => sum + thread.messages, 0);
  const shared = news.items.filter((item) => item.author !== "here");
  const waiting = shared.filter(({ activity }) => activity.type === "waiting");
  const needsYou = waiting.some(({ member }) => member === null);
  const status = needsYou
    ? m(msg({ context: "a followed thread's agent" })`waiting for you`)
    : shared.some(({ activity }) => activity.type === "working")
      ? m(msg({ context: "a followed thread's agent" })`working`)
      : waiting.length > 0
        ? m(
            msg({
              context: "a followed thread's agent",
            })`waiting for ${{ name: waiting[0]!.member!.name }}`,
          )
        : shared.some(({ activity }) => activity.type === "queued")
          ? m(msg({ context: "a followed thread's next turn" })`queued`)
          : messages === 0 && shared.some(({ activity }) => activity.type === "settled")
            ? m(msg({ context: "a followed thread its person put away" })`settled`)
            : null;
  const reply = news.items.findLast((item) => item.author === "here");
  return {
    parts: [
      threads.length === 0
        ? m(msg`News in a followed thread`)
        : threads.length === 1
          ? followedThreadName(threads[0]!.thread)
          : m(msg`${{ count: threads.length }} followed threads`),
      ...(messages > 0 ? [followedMessageCount(messages, m)] : []),
      ...(news.latestAt === null ? [] : [formatTime(news.latestAt)]),
      ...(reply === undefined ? [] : [`“${followedPreview(reply.text)}”`]),
    ],
    status,
    needsYou,
  };
}

const SHOWN_FIRST = 2;
const SHOWN_LAST = 3;

/** The rows an unfolded thread starts with; `hidden` is how many lie between the two ends. */
export function followedRowsShown(
  items: ReadonlyArray<FollowedNewsItem>,
  all: boolean,
): {
  readonly first: ReadonlyArray<FollowedNewsItem>;
  readonly hidden: number;
  readonly last: ReadonlyArray<FollowedNewsItem>;
} {
  const hidden = items.length - SHOWN_FIRST - SHOWN_LAST;
  return all || hidden < 2
    ? { first: items, hidden: 0, last: [] }
    : { first: items.slice(0, SHOWN_FIRST), hidden, last: items.slice(-SHOWN_LAST) };
}

const itemStatus = (item: SharedTimelineEntry, m: M): string | null => {
  const { activity, member } = item;
  switch (activity.type) {
    case "message":
      return null;
    case "working":
      return activity.detail ? m(msg`Working: ${{ step: activity.detail }}`) : m(msg`Working`);
    case "waiting":
      return member === null
        ? m(msg`Waiting for you`)
        : m(msg`Waiting for ${{ name: member.name }}`);
    case "queued":
      return m(msg`Queued`);
    case "stopped":
      return m(msg`Stopped`);
    case "settled":
      return m(msg`Settled their thread`);
  }
};

/** One thing that was said, as an unfolded thread lists it. */
export function followedItemLine(
  item: FollowedNewsItem,
  m: M,
): { readonly author: string; readonly line: string } {
  if (item.author === "here") {
    return {
      author: m(
        msg({ context: "author of a reply given in this thread, not the followed one" })`Here`,
      ),
      line: followedPreview(item.text),
    };
  }
  const { attachments, author, member, text } = item;
  const status = itemStatus(item, m);
  return {
    author:
      author === "person"
        ? (member?.name ?? m(msg({ context: "author of the user's own message" })`You`))
        : member === null
          ? m(msg({ context: "author of a reply in a followed thread" })`Agent`)
          : m(msg`${{ name: member.name }}'s agent`),
    line: [
      ...(status === null ? [] : [status]),
      ...(text === "" ? [] : [followedPreview(text)]),
      ...(attachments === 0
        ? []
        : [
            m(
              msg`${plural(
                { count: attachments },
                {
                  one: part`${{ count: attachments }} attachment`,
                  other: part`${{ count: attachments }} attachments`,
                },
              )}`,
            ),
          ]),
    ].join(" · "),
  };
}
