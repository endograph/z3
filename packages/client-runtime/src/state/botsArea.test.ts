import { describe, expect, it } from "vite-plus/test";
import {
  botsAreaExtent,
  botsAreaListOffset,
  botsAreaListShift,
  botsAreaOpensOnRelease,
  botsAreaStretch,
} from "./botsArea.ts";

describe("bots area", () => {
  it("opens to exactly its rows, or to the room there is", () => {
    const size = { rowHeight: 44, chrome: 10, available: 500 };
    expect(botsAreaExtent({ ...size, rowCount: 3 })).toEqual({ extent: 142, rowsScroll: false });
    expect(botsAreaExtent({ ...size, rowCount: 30 })).toEqual({ extent: 500, rowsScroll: true });
    expect(botsAreaExtent({ ...size, rowCount: 3, available: -20 }).extent).toBe(0);
  });

  it("follows the finger exactly between its ends and gives a little past the open one", () => {
    expect(botsAreaStretch(-30, 200)).toBe(0);
    expect(botsAreaStretch(1, 200)).toBe(1);
    expect(botsAreaStretch(200, 200)).toBe(200);
    expect(botsAreaStretch(210, 200)).toBeGreaterThan(200);
    expect(botsAreaStretch(210, 200)).toBeLessThan(210);
    expect(botsAreaStretch(5_000, 200)).toBeLessThan(236);
  });

  it("settles by the last direction of a flick, else by the way a long enough pull went", () => {
    const at = (startStretch: number, stretch: number, velocity: number, wasOpen: boolean) =>
      botsAreaOpensOnRelease({ startStretch, stretch, velocity, wasOpen, extent: 400 });
    expect(at(0, 10, 900, false)).toBe(true);
    expect(at(400, 390, -900, true)).toBe(false);
    // Pulled most of the way down, then flicked back up.
    expect(at(0, 300, -900, false)).toBe(false);
    expect(at(0, 40, 0, false)).toBe(false);
    expect(at(0, 90, 0, false)).toBe(true);
    expect(at(400, 370, 0, true)).toBe(true);
    expect(at(400, 310, 0, true)).toBe(false);
    // Caught on its way: a pull decides, a mere touch lets it go on.
    expect(at(100, 160, 0, true)).toBe(true);
    expect(at(300, 240, 0, true)).toBe(false);
    expect(at(100, 105, 0, true)).toBe(true);
    expect(at(30, 0, 0, true)).toBe(false);
    // One bot: half of a short area is enough.
    expect(
      botsAreaOpensOnRelease({
        startStretch: 0,
        stretch: 30,
        extent: 54,
        velocity: 0,
        wasOpen: false,
      }),
    ).toBe(true);
  });

  it("covers the preview rows before it pushes the threads", () => {
    expect(botsAreaListShift(0, 88)).toBe(0);
    expect(botsAreaListShift(88, 88)).toBe(0);
    expect(botsAreaListShift(120, 88)).toBe(32);
    expect(botsAreaListShift(12, 0)).toBe(12);
  });

  it("moves a list at its top with the area and leaves a scrolled one alone", () => {
    const inset = 150;
    expect(botsAreaListOffset({ inset, offset: -150, previousShift: 0, shift: 8 })).toBe(-158);
    expect(botsAreaListOffset({ inset, offset: -158, previousShift: 8, shift: 3 })).toBe(-153);
    expect(botsAreaListOffset({ inset, offset: 400, previousShift: 0, shift: 200 })).toBe(400);
    // Scrolled a little while open: it joins the edge once the edge reaches the first thread.
    expect(botsAreaListOffset({ inset, offset: -300, previousShift: 200, shift: 160 })).toBe(-300);
    expect(botsAreaListOffset({ inset, offset: -300, previousShift: 160, shift: 140 })).toBe(-290);
  });
});
