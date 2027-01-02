import { describe, expect, it } from "vite-plus/test";

import {
  CLASSIC_STORED_SIDEBAR_ROW_LAYOUT,
  DEFAULT_STORED_SIDEBAR_ROW_LAYOUT,
} from "@t3tools/shared/sidebarRowLayout";

import {
  insertSidebarRowSpacer,
  MOBILE_DEFAULT_STORED_LAYOUT,
  moveSidebarRowToken,
  newestAgentSidebarRowLayout,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  SIDEBAR_ROW_ITEMS,
  sidebarRowStyle,
  sidebarRowDropIndex,
  storedSidebarRowLayout,
  withoutSidebarRowItem,
  withSidebarRowStyle,
  type SidebarRowLayout,
} from "./threadRowLayout.ts";

const ids = (tokens: ReadonlyArray<{ id: string }> | null) => tokens?.map((token) => token.id);
const LINES = ["top", "middle", "bottom", "hidden"] as const;
const VISIBLE_LINES = ["top", "middle", "bottom"] as const;

it("drops a chip on the nearest wrapped line from padding, a gap or its own line", () => {
  const chips = [
    { key: "icon", rect: { x: 0, y: 8, width: 30, height: 28 } },
    { key: "title", rect: { x: 36, y: 10, width: 100, height: 24 } },
    { key: "time", rect: { x: 0, y: 42, width: 60, height: 28 } },
  ];
  expect(sidebarRowDropIndex(chips, "branch", { x: 150, y: 2 })).toBe(2);
  expect(sidebarRowDropIndex(chips, "branch", { x: 45, y: 41 })).toBe(3);
  expect(sidebarRowDropIndex(chips, "time", { x: 0, y: 50 })).toBe(2);
});

describe("stored thread row layouts", () => {
  it.each([
    {
      name: "unknown ids, junk, and bad forms",
      stored: { top: ["", ":", "bogus", "branch:bogus"] },
    },
  ])("tolerates $name and fills in what it never mentions", ({ stored }) => {
    const layout = resolveSidebarRowLayout(stored);
    const placed = LINES.flatMap((line) => layout[line]).filter((token) => token.id !== "spacer");
    expect(placed.map((token) => token.id).toSorted()).toEqual(
      SIDEBAR_ROW_ITEMS.map((item) => item.id)
        .filter((id) => id !== "spacer")
        .toSorted(),
    );
    expect(layout.hidden.map((token) => token.id)).not.toContain("title");
    expect(layout.keepLines).toEqual([]);
    expect(resolveSidebarRowLayout(storedSidebarRowLayout(layout))).toEqual(layout);
  });
});

it("keeps the pull request's number on phones, whose default names no form", () => {
  const layout = resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT);
  expect(layout.bottom.find((token) => token.id === "pullRequest")?.form).toBe("wide");
});

describe("web row styles", () => {
  const sameHeight = (layout: SidebarRowLayout) =>
    setSidebarRowLineKept(setSidebarRowLineKept(layout, "middle", true), "bottom", true);

  it("reads an unset layout as Compact, and saves Compact as unset", () => {
    const layout = resolveSidebarRowLayout({});
    expect(sidebarRowStyle(layout)).toBe("compact");
    expect(layout).toEqual(resolveSidebarRowLayout(DEFAULT_STORED_SIDEBAR_ROW_LAYOUT));
    expect(storedSidebarRowLayout(withSidebarRowStyle(layout, "compact"))).toEqual({});
  });

  it("writes Classic out and reads it back, with either row height", () => {
    const classic = withSidebarRowStyle(resolveSidebarRowLayout({}), "classic");
    for (const layout of [classic, sameHeight(classic)]) {
      const saved = storedSidebarRowLayout(layout);
      expect(saved).toMatchObject({ bottom: CLASSIC_STORED_SIDEBAR_ROW_LAYOUT.bottom });
      expect(resolveSidebarRowLayout(saved)).toEqual(layout);
      expect(sidebarRowStyle(resolveSidebarRowLayout(saved))).toBe("classic");
    }
    expect(withSidebarRowStyle(sameHeight(classic), "compact").keepLines).toHaveLength(2);
  });

  it("reads Classic saved before pull requests had forms, or with its form, as Classic", () => {
    for (const pullRequest of ["pullRequest", "pullRequest:wide"]) {
      const layout = resolveSidebarRowLayout({
        ...CLASSIC_STORED_SIDEBAR_ROW_LAYOUT,
        bottom: CLASSIC_STORED_SIDEBAR_ROW_LAYOUT.bottom.map((item) =>
          item === "pullRequest:wide" ? pullRequest : item,
        ),
      });
      expect(sidebarRowStyle(layout), pullRequest).toBe("classic");
      expect(layout.bottom.find((token) => token.id === "pullRequest")?.form).toBe("wide");
    }
  });

  it("fills the gaps of a partly saved layout from Classic, which it was arranged from", () => {
    const layout = resolveSidebarRowLayout({ hidden: ["projectIcon"] });
    expect(sidebarRowStyle(layout)).toBe("custom");
    expect(ids(layout.top)).toEqual(["projectName", "time"]);
    expect(ids(layout.bottom)).toEqual([
      "agents",
      "environment",
      "terminals",
      "subagents",
      "pullRequest",
      "issues",
    ]);
    expect(ids(layout.hidden)).toEqual(["projectIcon", "branch"]);
  });
});

// Mulberry32: seeded, so a failure reproduces from its iteration.
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.each([
  { name: "web", defaults: undefined },
  { name: "mobile", defaults: MOBILE_DEFAULT_STORED_LAYOUT },
])("$name layout edits", ({ defaults }) => {
  it("keep every item once, the title visible, and survive a save after any edit sequence", () => {
    const next = random(42);
    const pick = <T>(values: ReadonlyArray<T>) => values[Math.floor(next() * values.length)]!;
    for (let run = 0; run < 60; run++) {
      let layout: SidebarRowLayout = resolveSidebarRowLayout({}, defaults);
      for (let step = 0; step < 20; step++) {
        const keys = LINES.flatMap((line) => layout[line].map((token) => token.key));
        const index = pick([0, 1, 3, Number.POSITIVE_INFINITY]);
        layout = pick([
          () => moveSidebarRowToken(layout, pick(keys), pick(LINES), index),
          () => setSidebarRowTokenForm(layout, pick(keys), pick(["wide", "compact"] as const)),
          () => {
            // Both settings screens toggle both lines together.
            const kept = next() < 0.5;
            return setSidebarRowLineKept(
              setSidebarRowLineKept(layout, "middle", kept),
              "bottom",
              kept,
            );
          },
          () => insertSidebarRowSpacer(layout, pick(VISIBLE_LINES), index).layout,
          () => withoutSidebarRowItem(layout, pick(SIDEBAR_ROW_ITEMS).id),
        ])();
        const tokens = LINES.flatMap((line) => layout[line]);
        const keysAfter = tokens.map((token) => token.key);
        expect(new Set(keysAfter).size, `run ${run} step ${step}`).toBe(keysAfter.length);
        expect(tokens.filter((token) => token.id !== "spacer")).toHaveLength(
          SIDEBAR_ROW_ITEMS.length - 1,
        );
        expect(ids(layout.hidden)).not.toContain("title");
        expect(ids(layout.hidden)).not.toContain("spacer");
        const saved = storedSidebarRowLayout(layout, defaults);
        const reloaded = resolveSidebarRowLayout(saved, defaults);
        expect(storedSidebarRowLayout(reloaded, defaults), `run ${run} step ${step}`).toEqual(
          saved,
        );
      }
    }
  });
});

it("takes the newest agent set across servers, and none older than a local edit", () => {
  const config = (setAt: string) => ({
    settings: { defaultSidebarRowLayout: { top: [setAt] }, defaultSidebarRowLayoutSetAt: setAt },
  });
  const configs = ["2026-11-27", "2026-11-29", "2026-11-28"].map(config);
  expect(newestAgentSidebarRowLayout(configs, "")).toEqual({
    layout: { top: ["2026-11-29"] },
    setAt: "2026-11-29",
  });
  expect(newestAgentSidebarRowLayout(configs, "2026-11-29")).toBeNull();
  expect(newestAgentSidebarRowLayout([config("")], "")).toBeNull();
});
