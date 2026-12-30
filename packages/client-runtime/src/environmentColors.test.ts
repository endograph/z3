import { expect, it } from "vite-plus/test";

import { ENVIRONMENT_COLORS, environmentColors } from "./environmentColors.ts";

const ids = Array.from({ length: 40 }, (_, index) => `environment-${index}`);

it("gives every environment its own color until all are used", () => {
  for (let start = 0; start + ENVIRONMENT_COLORS.length <= ids.length; start++) {
    const known = ids.slice(start, start + ENVIRONMENT_COLORS.length);
    expect(new Set(environmentColors(known).values()).size).toBe(ENVIRONMENT_COLORS.length);
  }
  expect(environmentColors(ids).size).toBe(ids.length);
});

it("does not depend on order, and a new environment keeps the colors nobody else picked", () => {
  const known = ids.slice(0, 3);
  expect(environmentColors(known.toReversed())).toEqual(environmentColors(known));
  for (const id of ids) {
    const alone = environmentColors([id]).get(id);
    for (const other of ids) {
      if (environmentColors([other]).get(other) === alone) continue;
      expect(environmentColors([id, other]).get(id)).toBe(alone);
    }
  }
});
