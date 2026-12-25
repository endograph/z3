import { describe, expect, it } from "vite-plus/test";

import {
  edgeBubbleShowsOnRoute,
  edgeCardOffset,
  edgeDragProgress,
  edgeOpenAfterDrag,
  resolveEdgeCardRect,
  resolveEdgeCenterY,
  resolveEdgeDragBand,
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
  it("shows on pages and the bot sheet, not on other sheets or edge-to-edge content", () => {
    expect(edgeBubbleShowsOnRoute({ name: "Home" })).toBe(true);
    expect(edgeBubbleShowsOnRoute({ name: "BotThread", presentation: "formSheet" })).toBe(true);
    expect(edgeBubbleShowsOnRoute({ name: "GitCommit", presentation: "formSheet" })).toBe(false);
    expect(edgeBubbleShowsOnRoute({ name: "ThreadTerminal" })).toBe(false);
    expect(edgeBubbleShowsOnRoute({ name: "Welcome", headerShown: false })).toBe(false);
  });
});
