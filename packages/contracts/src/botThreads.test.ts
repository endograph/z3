import { describe, expect, it } from "vite-plus/test";

import {
  BOT_ORDER_KEY_MAX_LENGTH,
  BOT_THREAD_TAG,
  botOrderKey,
  hasBotThreadTag,
  hasLegacyBotsGroupTag,
  isBotThread,
  isBotOrderKey,
  LEGACY_BOTS_GROUP_TAG,
  planBotOrderTagChanges,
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

  it("keeps a bot's place at every step of a move, and removes it with the bot tag", () => {
    let tags: string[] = [BOT_THREAD_TAG, "bot-order:n", "ops"];
    const seen = planBotOrderTagChanges(tags, "g").map((change) => {
      tags = change.tagged ? [...tags, change.tag] : tags.filter((tag) => tag !== change.tag);
      return botOrderKey(tags);
    });
    expect(seen).toEqual(["g", "g"]);
    expect(tags).toEqual([BOT_THREAD_TAG, "ops", "bot-order:g"]);
    expect(planBotOrderTagChanges(tags, "g")).toEqual([]);
    // A move that stopped halfway, then went back to the first place.
    expect(planBotOrderTagChanges(["bot-order:n", "bot-order:g"], "n")).toEqual([
      { tag: "bot-order:g", tagged: false },
    ]);
    expect(planBotTagChanges(tags, false)).toEqual([
      { tag: BOT_THREAD_TAG, tagged: false },
      { tag: "bot-order:g", tagged: false },
    ]);
  });

  it("reads only order keys another key can still be placed around", () => {
    expect(botOrderKey(["bot-order:n", "bot-order:", "bot-order:na", "bot-order:N"])).toBe("n");
    expect(botOrderKey([BOT_THREAD_TAG])).toBeNull();
    expect(isBotOrderKey("b".repeat(BOT_ORDER_KEY_MAX_LENGTH))).toBe(true);
    expect(isBotOrderKey("b".repeat(BOT_ORDER_KEY_MAX_LENGTH + 1))).toBe(false);
  });
});
