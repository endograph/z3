import { describe, expect, it } from "vite-plus/test";

import {
  edgeBubbleShowsOnRoute,
  edgeCardOffset,
  edgeDragProgress,
  edgeOpenAfterDrag,
  edgeOpenAfterPull,
  edgeTargetReach,
  type EdgeTarget,
  resolveEdgeCardRect,
  resolveEdgeCenterY,
  resolveEdgeDragBand,
  resolveEdgeTarget,
  resolveReleasedEdgeTarget,
  shouldStartEdgeDrag,
} from "./edgeGeometry";

const SCREEN = { windowWidth: 402, windowHeight: 874, topInset: 62, bottomInset: 34 };

describe("Attention swipes", () => {
  it("captures left pulls on Tide and right pulls on the card, not taps or vertical scrolls", () => {
    expect(shouldStartEdgeDrag(false, -10, 2)).toBe(true);
    expect(shouldStartEdgeDrag(true, 12, 3)).toBe(true);
    expect(shouldStartEdgeDrag(true, -12, 3)).toBe(false);
    expect(shouldStartEdgeDrag(true, 4, 1)).toBe(false);
    expect(shouldStartEdgeDrag(true, 14, 24)).toBe(false);
  });

  it("tracks the finger in both directions without overshooting", () => {
    expect(edgeCardOffset(390, edgeDragProgress(false, -90, 390))).toBeCloseTo(300);
    expect(edgeCardOffset(390, edgeDragProgress(true, 90, 390))).toBeCloseTo(90);
    expect(edgeCardOffset(390, 1.04)).toBe(0);
    expect(edgeCardOffset(390, -0.02)).toBe(390);
  });

  it("snaps back short pulls and respects a last-moment reversal", () => {
    expect(edgeOpenAfterDrag(false, -40, 0)).toBe(true);
    expect(edgeOpenAfterDrag(true, 40, 0)).toBe(false);
    expect(edgeOpenAfterDrag(true, 15, 0)).toBe(true);
    expect(edgeOpenAfterDrag(true, 15, 0.35)).toBe(false);
    expect(edgeOpenAfterDrag(true, 50, -0.35)).toBe(true);
    expect(edgeOpenAfterDrag(false, -50, 0.35)).toBe(false);
  });
});

describe("resolveEdgeTarget", () => {
  it("leaves a pull up on Attention while bots are off", () => {
    const up = { current: "attention", dx: -60, dy: -90, roomAbove: 375, roomBelow: 400 } as const;
    expect(resolveEdgeTarget(up)).toBe("bots");
    expect(resolveEdgeTarget({ ...up, bots: false })).toBe("attention");
    expect(resolveEdgeTarget({ ...up, dy: 90, bots: false })).toBe("workspaces");
  });

  /** The target after each point of a pull, given as travel since it began. */
  function pull(
    points: ReadonlyArray<readonly [dx: number, dy: number]>,
    room: { readonly above: number; readonly below: number } = { above: 375, below: 400 },
  ): EdgeTarget[] {
    let current: EdgeTarget = "attention";
    return points.map(([dx, dy]) => {
      current = resolveEdgeTarget({
        current,
        dx,
        dy,
        roomAbove: room.above,
        roomBelow: room.below,
      });
      return current;
    });
  }

  it("stays on Attention through a thumb's arc, up or down", () => {
    const radius = 300;
    for (const direction of [1, -1]) {
      const arc = Array.from({ length: 18 }, (_, step) => {
        const x = step * 10;
        return [-x, direction * (radius - Math.sqrt(radius ** 2 - x ** 2))] as const;
      });
      expect(new Set(pull(arc))).toEqual(new Set(["attention"]));
    }
  });

  it("stays on Attention in a quick flick that drifts", () => {
    expect(
      pull([
        [-30, -8],
        [-95, -30],
        [-170, -46],
      ]),
    ).toEqual(["attention", "attention", "attention"]);
  });

  it("goes up to Bots, down to Workspaces and straight across between them", () => {
    expect(
      pull([
        [-50, -20],
        [-60, -32],
        [-60, 0],
        [-60, 32],
        [-60, -32],
      ]),
    ).toEqual(["attention", "bots", "attention", "workspaces", "bots"]);
  });

  it("ignores up and down until the finger passes the middle of the screen", () => {
    const reach = edgeTargetReach(402);
    const at = (current: EdgeTarget, dx: number) =>
      resolveEdgeTarget({ current, dx, dy: -90, roomAbove: 375, roomBelow: 400, reach });
    expect(at("attention", -190)).toBe("attention");
    expect(at("attention", -202)).toBe("bots");
    expect(at("bots", -190)).toBe("bots");
    expect(at("bots", -170)).toBe("attention");
    const flick = { dx: -120, dy: -70, vx: -0.4, vy: -1.2, roomAbove: 375, roomBelow: 400, reach };
    expect(resolveReleasedEdgeTarget({ current: "attention", ...flick })).toBe("attention");
    expect(edgeTargetReach(1024)).toBe(240);
  });

  it("reaches both targets with the card fully out", () => {
    expect(pull([[-380, -62]])).toEqual(["bots"]);
    expect(pull([[-380, 62]])).toEqual(["workspaces"]);
  });

  it("holds a target through jitter and a longer pull, until the finger is nearly level", () => {
    expect(
      pull([
        [-60, -31],
        [-60, -28],
        [-200, -25],
        [-200, -17],
        [-200, -15],
        [-60, -25],
      ]),
    ).toEqual(["bots", "bots", "bots", "bots", "attention", "attention"]);
  });

  it("needs less travel near the top or bottom, and still tells the targets apart", () => {
    const nearTop = { above: 50, below: 700 };
    expect(pull([[-60, -29]], { above: 40, below: 700 })).toEqual(["bots"]);
    expect(pull([[-60, 29]], nearTop)).toEqual(["attention"]);
    expect(pull([[-60, 29]], { above: 700, below: 40 })).toEqual(["workspaces"]);
    const noRoom = { above: 0, below: 800 };
    expect(
      pull(
        [
          [-60, -10],
          [-60, -25],
          [-60, -18],
          [-60, -12],
        ],
        noRoom,
      ),
    ).toEqual(["attention", "bots", "bots", "attention"]);
  });
});

describe("letting go of a pull", () => {
  const room = { roomAbove: 375, roomBelow: 400 };
  const released = (dx: number, dy: number, vx: number, vy: number) =>
    resolveReleasedEdgeTarget({ current: "attention", dx, dy, vx, vy, ...room });

  it("lands a fast steep flick on the target it was heading for", () => {
    expect(released(-30, -18, -0.5, -0.8)).toBe("bots");
    expect(released(-30, 18, 0.1, 0.8)).toBe("workspaces");
  });

  it("leaves a flick across on Attention, however much it drifts", () => {
    expect(released(-95, -30, -1.5, -0.5)).toBe("attention");
    expect(released(-60, -20, -0.3, 0.6)).toBe("attention");
  });

  it("keeps a picked target through the slide back at the end of a flick", () => {
    const end = { target: "bots", dx: -40, vx: 0.3, vy: -0.9, canceled: false } as const;
    expect(edgeOpenAfterPull(end)).toBe(true);
    expect(edgeOpenAfterPull({ ...end, canceled: true })).toBe(true);
    expect(edgeOpenAfterPull({ ...end, vx: 0.8, vy: -0.1 })).toBe(false);
    expect(edgeOpenAfterPull({ ...end, dx: -8 })).toBe(false);
    expect(edgeOpenAfterPull({ ...end, target: "attention", vx: 0.3, vy: 0 })).toBe(false);
  });
});

describe("resolveEdgeCenterY", () => {
  it("rests mid-screen and moves between the header and composer over a keyboard", () => {
    expect(resolveEdgeCenterY({ ...SCREEN, keyboardHeight: 0 })).toBe(437);
    const lifted = resolveEdgeCenterY({ ...SCREEN, keyboardHeight: 336 });
    expect(lifted).toBeGreaterThan(118 + 22);
    expect(lifted).toBeLessThan(874 - 336 - 116);
  });
  it("stays below the header when the keyboard leaves no room", () => {
    expect(resolveEdgeCenterY({ ...SCREEN, windowHeight: 402, keyboardHeight: 240 })).toBe(140);
  });
});

describe("resolveEdgeDragBand", () => {
  it("covers half the usable height around Tide and stays above a keyboard", () => {
    const band = resolveEdgeDragBand({ ...SCREEN, keyboardHeight: 0 });
    expect(band.height).toBe((874 - 62 - 34) / 2);
    expect(band.top + band.height / 2).toBe(437);
    const lifted = resolveEdgeDragBand({ ...SCREEN, keyboardHeight: 336 });
    expect(lifted.top).toBeGreaterThan(62);
    expect(lifted.top + lifted.height).toBeLessThan(874 - 336);
  });
});

describe("resolveEdgeCardRect", () => {
  it("centres a short card on the bubble and keeps a tall one inside the safe area", () => {
    const short = resolveEdgeCardRect({ ...SCREEN, cardHeight: 240, docked: false });
    expect(short.y + short.height / 2).toBe(437);
    expect(short.x + short.width).toBe(390);
    const tall = resolveEdgeCardRect({ ...SCREEN, cardHeight: 790, docked: false });
    expect(tall.y).toBe(70);
  });
  it("runs a docked card to the screen edge", () => {
    const card = resolveEdgeCardRect({ ...SCREEN, cardHeight: 240, docked: true });
    expect(card.x + card.width).toBe(402);
  });
});

describe("edgeBubbleShowsOnRoute", () => {
  it("shows on pages, not on sheets or edge-to-edge content", () => {
    expect(edgeBubbleShowsOnRoute({ name: "Home" })).toBe(true);
    expect(edgeBubbleShowsOnRoute({ name: "GitCommit", presentation: "formSheet" })).toBe(false);
    expect(edgeBubbleShowsOnRoute({ name: "ThreadTerminal" })).toBe(false);
    expect(edgeBubbleShowsOnRoute({ name: "Welcome", headerShown: false })).toBe(false);
  });
});
