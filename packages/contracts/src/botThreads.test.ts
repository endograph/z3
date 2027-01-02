import { describe, expect, it } from "vite-plus/test";

import {
  BOT_THREAD_TAG,
  hasBotThreadTag,
  hasLegacyBotsGroupTag,
  isBotThread,
  LEGACY_BOTS_GROUP_TAG,
  planBotTagChanges,
} from "./botThreads.ts";

describe("botThreads", () => {
  it("detects both first-class bot and legacy group:bots tags", () => {
    expect(isBotThread(undefined)).toBe(false);
    expect(isBotThread(["ops", "group:alerts"])).toBe(false);
    expect(isBotThread([BOT_THREAD_TAG])).toBe(true);
    expect(isBotThread([LEGACY_BOTS_GROUP_TAG])).toBe(true);
    expect(hasBotThreadTag([LEGACY_BOTS_GROUP_TAG])).toBe(false);
    expect(hasLegacyBotsGroupTag([LEGACY_BOTS_GROUP_TAG])).toBe(true);
  });

  it("plans tag writes for marking, migrating legacy group:bots, and unmarking", () => {
    expect(planBotTagChanges(["ops"], true)).toEqual([{ tag: BOT_THREAD_TAG, tagged: true }]);
    expect(planBotTagChanges(["ops", LEGACY_BOTS_GROUP_TAG], true)).toEqual([
      { tag: BOT_THREAD_TAG, tagged: true },
      { tag: LEGACY_BOTS_GROUP_TAG, tagged: false },
    ]);
    expect(planBotTagChanges([BOT_THREAD_TAG], true)).toEqual([]);

    expect(planBotTagChanges([BOT_THREAD_TAG, LEGACY_BOTS_GROUP_TAG], false)).toEqual([
      { tag: BOT_THREAD_TAG, tagged: false },
      { tag: LEGACY_BOTS_GROUP_TAG, tagged: false },
    ]);
    expect(planBotTagChanges([LEGACY_BOTS_GROUP_TAG], false)).toEqual([
      { tag: LEGACY_BOTS_GROUP_TAG, tagged: false },
    ]);
    expect(planBotTagChanges(["ops"], false)).toEqual([]);
  });
});
