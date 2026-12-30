/** One tick of Tide, in CSS px or points. The desktop trigger lays the strip on its side. */
export const TIDE_TICK = { length: 8, thickness: 2, gap: 4 } as const;
export const TIDE_TICK_PITCH = TIDE_TICK.length + TIDE_TICK.gap;

/** The status dot on an avatar in the bot row; the ring takes the surface's color. */
export const BOT_ROW_DOT = { size: 6, ring: 1 } as const;
