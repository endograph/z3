import {
  type FollowReply,
  isFollowNotice,
  mergeFollowedNews,
} from "@t3tools/client-runtime/state/followed-news";
import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/follows";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export const mergeFollowedRows = (
  rows: MessagesTimelineRow[],
  entries: ReadonlyArray<SharedTimelineEntry>,
  replies: ReadonlyArray<FollowReply>,
  expandedIds: ReadonlySet<string>,
): MessagesTimelineRow[] =>
  mergeFollowedNews<MessagesTimelineRow, MessagesTimelineRow>(rows, entries, replies, {
    at: (row) => (row.kind === "working" ? "working" : row.createdAt),
    isNotice: (row) =>
      row.kind === "work" &&
      row.groupedEntries.every((entry) => isFollowNotice(entry.projectedItem?.item)),
    toRow: (news) => ({
      kind: "followed-news",
      id: news.id,
      createdAt: news.latestAt,
      news,
      expanded: expandedIds.has(news.id),
    }),
  }) as MessagesTimelineRow[];
