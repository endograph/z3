import { describe, expect, it } from "vite-plus/test";

import {
  edgeBubbleShowsOnRoute,
  edgeCardOffset,
  edgeDragProgress,
  edgeOpenAfterDrag,
  type EdgeTarget,
  resolveEdgeCardRect,
  resolveEdgeCenterY,
  resolveEdgeDragBand,
  resolveEdgeTarget,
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
      const arc = Array.from({ length: 21 }, (_, step) => {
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
        [-60, -52],
        [-60, 0],
        [-60, 52],
        [-60, -52],
      ]),
    ).toEqual(["attention", "bots", "attention", "workspaces", "bots"]);
  });

  it("reaches both targets with the card fully out", () => {
    expect(pull([[-380, -92]])).toEqual(["bots"]);
    expect(pull([[-380, 92]])).toEqual(["workspaces"]);
  });

  it("holds a target through jitter and a longer pull, until the finger is nearly level", () => {
    expect(
      pull([
        [-60, -51],
        [-60, -48],
        [-200, -45],
        [-200, -33],
        [-200, -31],
        [-60, -45],
      ]),
    ).toEqual(["bots", "bots", "bots", "bots", "attention", "attention"]);
  });

  it("needs less travel near the top or bottom, and still tells the targets apart", () => {
    const nearTop = { above: 50, below: 700 };
    expect(pull([[-60, -31]], nearTop)).toEqual(["bots"]);
    expect(pull([[-60, 31]], nearTop)).toEqual(["attention"]);
    expect(pull([[-60, 31]], { above: 700, below: 50 })).toEqual(["workspaces"]);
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
