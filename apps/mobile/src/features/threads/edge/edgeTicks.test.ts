import { describe, expect, it } from "vite-plus/test";

import { type EdgeTick, resolveShownTicks } from "./edgeTicks";

describe("resolveShownTicks", () => {
  it("caps the ticks at five and folds unread replies into one more", () => {
    const running = Array.from({ length: 7 }, (_, index): EdgeTick => ({
      key: `run-${index}`,
      status: "working",
    }));
    const shown = resolveShownTicks([
      { key: "question", status: "input" },
      ...running,
      { key: "read-me", status: "unread" },
      { key: "read-me-too", status: "unread" },
    ]);
    expect(shown.map((tick) => tick.key)).toEqual([
      "question",
      "run-0",
      "run-1",
      "run-2",
      "run-3",
      "unread",
    ]);
  });
});
