import {
  type FollowedNews,
  type FollowReply,
  isFollowNotice,
  mergeFollowedNews,
} from "@t3tools/client-runtime/state/followed-news";
import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/follows";

import type { ThreadFeedRow } from "./pending-thread-feed";

/** What followed threads brought, as one row of this feed. */
export interface FollowedNewsFeedEntry {
  readonly type: "followed-news";
  readonly id: string;
  readonly createdAt: string;
  readonly news: FollowedNews;
  readonly expanded: boolean;
}

export const mergeFollowedFeed = (
  rows: ReadonlyArray<ThreadFeedRow>,
  entries: ReadonlyArray<SharedTimelineEntry>,
  replies: ReadonlyArray<FollowReply>,
  expandedGroups: Readonly<Record<string, boolean>>,
): ReadonlyArray<ThreadFeedRow> =>
  mergeFollowedNews<ThreadFeedRow, FollowedNewsFeedEntry>(rows, entries, replies, {
    at: (row) => (row.type === "thinking" ? "working" : row.createdAt),
    isNotice: (row) =>
      row.type === "activity-group" &&
      row.activities.every(({ projectedItem }) => isFollowNotice(projectedItem.item)),
    toRow: (news) => ({
      type: "followed-news",
      id: news.id,
      createdAt: news.latestAt ?? "",
      news,
      expanded: expandedGroups[news.id] ?? false,
    }),
  });
