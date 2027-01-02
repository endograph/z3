import { BOT_ROW_DOT } from "@t3tools/shared/statusSizing";

import type { BotStatusDot } from "./botThreads";

// React Native draws a border inside the box, so the box holds the dot and its ring.
export const BOT_ROW_DOT_STYLE = {
  width: BOT_ROW_DOT.size + BOT_ROW_DOT.ring * 2,
  height: BOT_ROW_DOT.size + BOT_ROW_DOT.ring * 2,
  right: -BOT_ROW_DOT.ring,
  bottom: -BOT_ROW_DOT.ring,
  borderWidth: BOT_ROW_DOT.ring,
} as const;

export const BOT_DOT_CLASS_NAME: Record<BotStatusDot, string> = {
  input: "bg-adaptive-violet-600-400",
  attention: "bg-warning-foreground",
  failed: "bg-danger-foreground",
  unread: "bg-adaptive-emerald-600-400",
  working: "bg-adaptive-sky-600-400",
  waiting: "bg-foreground-muted",
};
