import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/multiplayer";

import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";

/** Places what others said by time; this person's own activity line stays below it. */
export function mergeSharedRows(
  rows: MessagesTimelineRow[],
  entries: ReadonlyArray<SharedTimelineEntry>,
): MessagesTimelineRow[] {
  if (entries.length === 0) return rows;
  const merged: MessagesTimelineRow[] = [];
  let next = 0;
  for (const row of rows) {
    const at = row.kind === "working" ? "9998" : row.createdAt;
    while (at !== null && next < entries.length && entries[next]!.createdAt < at) {
      merged.push(sharedRow(entries[next++]!));
    }
    merged.push(row);
  }
  while (next < entries.length) merged.push(sharedRow(entries[next++]!));
  return merged;
}

const sharedRow = (entry: SharedTimelineEntry): MessagesTimelineRow => ({
  kind: "shared-message",
  id: entry.id,
  createdAt: entry.createdAt,
  entry,
});
