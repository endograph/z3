import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
} from "./components/threadActionMenu.logic";
import { createMemoryStorage } from "./lib/storage";
import {
  extractLeadingThreadEmoji,
  getThreadAvatar,
  readThreadAvatarsState,
  resolveThreadAvatar,
  saveThreadAvatar,
  setThreadAvatarInState,
  THREAD_AVATARS_STORAGE_KEY,
  type ThreadAvatarsState,
} from "./threadAvatars";

describe("threadAvatars", () => {
  it("extracts leading emoji graphemes for automatic thread avatars", () => {
    expect(extractLeadingThreadEmoji("🦊 Fox")).toEqual({ emoji: "🦊", restTitle: "Fox" });
    expect(extractLeadingThreadEmoji("🛡️ Chief")).toEqual({ emoji: "🛡️", restTitle: "Chief" });
    expect(extractLeadingThreadEmoji("👨‍💻 Dev Bot")).toEqual({
      emoji: "👨‍💻",
      restTitle: "Dev Bot",
    });
    expect(extractLeadingThreadEmoji("🇺🇸 News")).toEqual({ emoji: "🇺🇸", restTitle: "News" });
    expect(extractLeadingThreadEmoji("🦊")).toEqual({ emoji: "🦊", restTitle: "" });
    expect(extractLeadingThreadEmoji("Fox")).toBeNull();
    expect(extractLeadingThreadEmoji("123 Monitor")).toBeNull();
    expect(extractLeadingThreadEmoji("   ")).toBeNull();
  });

  it("prefers explicit stored avatars over leading title emojis and preserves full title", () => {
    let state: ThreadAvatarsState = { version: 1, avatars: {} };
    // Automatic fallback from leading emoji strips the duplicate emoji from displayTitle.
    expect(resolveThreadAvatar(state.avatars, "fox:t1", "🦊 Fox")).toEqual({
      avatar: { kind: "emoji", emoji: "🦊" },
      source: "title-emoji",
      displayTitle: "Fox",
    });
    expect(resolveThreadAvatar(state.avatars, "fox:t1", "🦊")).toEqual({
      avatar: { kind: "emoji", emoji: "🦊" },
      source: "title-emoji",
      displayTitle: "🦊",
    });
    expect(resolveThreadAvatar(state.avatars, "fox:t1", "Plain title")).toBeNull();

    // Explicit Lucide/monogram/emoji override takes precedence and keeps title intact.
    state = setThreadAvatarInState(state, "fox:t1", {
      kind: "lucide",
      name: "bot",
      color: "blue",
    });
    expect(resolveThreadAvatar(state.avatars, "fox:t1", "🦊 Fox")).toEqual({
      avatar: { kind: "lucide", name: "bot", color: "blue" },
      source: "explicit",
      displayTitle: "🦊 Fox",
    });

    // Server avatar tags (including SVG/image assets) win over local overrides and leading emoji.
    expect(
      resolveThreadAvatar(state.avatars, "fox:t1", "🦊 Fox", ["ops", "avatar:monogram:orange:FX"]),
    ).toEqual({
      avatar: { kind: "monogram", text: "FX", color: "orange" },
      source: "explicit",
      displayTitle: "🦊 Fox",
    });
    expect(
      resolveThreadAvatar(state.avatars, "fox:t1", "🦊 Fox", [
        "ops",
        "avatar:asset:0123456789abcdef.svg",
      ]),
    ).toEqual({
      avatar: { kind: "asset", assetId: "0123456789abcdef.svg" },
      source: "explicit",
      displayTitle: "🦊 Fox",
    });

    // Clearing returns to null (or leading emoji fallback).
    state = setThreadAvatarInState(state, "fox:t1", null);
    expect(state.avatars["fox:t1"]).toBeUndefined();
    expect(resolveThreadAvatar(state.avatars, "fox:t1", "Plain title")).toBeNull();
  });

  it("persists a local avatar alongside saved overrides when the server refuses a tag", async () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
    try {
      const existing = { kind: "emoji", emoji: "🦊" };
      localStorage.setItem(
        THREAD_AVATARS_STORAGE_KEY,
        JSON.stringify({ version: 1, avatars: { "fox:t1": existing } }),
      );
      const avatar = { kind: "emoji", emoji: "🐸" } as const;
      await saveThreadAvatar({
        threadKey: "fox:t2",
        currentTags: [],
        avatar,
        setServerTag: async () => ({ _tag: "Failure" }),
      });
      expect(getThreadAvatar("fox:t1")).toEqual(existing);
      expect(getThreadAvatar("fox:t2")).toEqual(avatar);
      expect(readThreadAvatarsState()).toBe(readThreadAvatarsState());
      expect(JSON.parse(String(localStorage.getItem(THREAD_AVATARS_STORAGE_KEY)))).toEqual({
        version: 1,
        avatars: { "fox:t1": existing, "fox:t2": avatar },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("writes avatar updates through server tags when available and clears stale avatar tags", async () => {
    const calls: Array<{ tag: string; tagged: boolean }> = [];
    await saveThreadAvatar({
      threadKey: "fox:t1",
      currentTags: ["ops", "avatar:emoji:🦊"],
      avatar: { kind: "lucide", name: "bot", color: "blue" },
      setServerTag: async (tag, tagged) => {
        calls.push({ tag, tagged });
        return { _tag: "Success" };
      },
    });
    expect(calls).toEqual([
      { tag: "avatar:emoji:🦊", tagged: false },
      { tag: "avatar:lucide:blue:bot", tagged: true },
    ]);

    calls.length = 0;
    await saveThreadAvatar({
      threadKey: "fox:t1",
      currentTags: ["ops", "avatar:lucide:blue:bot"],
      avatar: null,
      setServerTag: async (tag, tagged) => {
        calls.push({ tag, tagged });
        return { _tag: "Success" };
      },
    });
    expect(calls).toEqual([{ tag: "avatar:lucide:blue:bot", tagged: false }]);
  });

  it("exposes Set/Change avatar in thread action menus even on read-only clients", () => {
    expect(threadActionRequiresOperate("avatar:set")).toBe(false);

    const baseState = {
      canOperate: false,
      branch: null,
      projectFilter: null,
      isPinned: false,
      isSettled: false,
      autoSettleEnabled: true,
      isSnoozed: false,
      canSnoozeNow: false,
      isRegeneratingTitle: false,
      isRunning: false,
      hasCompletedRun: false,
      supports: {
        settlement: true,
        autoSettleOptOut: false,
        snooze: true,
        pinning: true,
        titleRegeneration: false,
      },
      snoozePresets: [],
    } as const;

    const unset = buildThreadActionMenuItems({ ...baseState, hasCustomAvatar: false });
    const unsetItem = unset.find((item) => item.id === "avatar:set");
    expect(unsetItem).toEqual({
      id: "avatar:set",
      label: "Set avatar…",
    });

    const set = buildThreadActionMenuItems({ ...baseState, hasCustomAvatar: true });
    expect(set.find((item) => item.id === "avatar:set")).toMatchObject({
      id: "avatar:set",
      label: "Change avatar…",
    });

    const sidebarState = {
      ...baseState,
      supports: { settlement: true, snooze: true, pinning: true, titleRegeneration: false },
      confirmsDelete: false,
    } as const;
    const sidebar = buildSidebarThreadMenuItems({ ...sidebarState, hasCustomAvatar: false });
    const sidebarItem = sidebar.find((item) => item.id === "avatar:set");
    expect(sidebarItem).toEqual({ id: "avatar:set", label: "Set avatar…" });
    expect(
      buildSidebarThreadMenuItems({ ...sidebarState, hasCustomAvatar: true }).find(
        (item) => item.id === "avatar:set",
      ),
    ).toMatchObject({ label: "Change avatar…" });
  });
});
