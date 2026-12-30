import type { BotStatusDot } from "../botThreads";

/** One active thread, as the strip on the edge shows it. */
export interface EdgeTick {
  readonly key: string;
  readonly status: BotStatusDot;
}

export const MAX_TICKS = 5;
const UNREAD_TICK: EdgeTick = { key: "unread", status: "unread" };

/** Unread replies share one tick, so a pile of them can't bury what is running or waiting. */
export function resolveShownTicks(ticks: ReadonlyArray<EdgeTick>): ReadonlyArray<EdgeTick> {
  const shown = ticks.filter((tick) => tick.status !== "unread").slice(0, MAX_TICKS);
  return ticks.some((tick) => tick.status === "unread") ? [...shown, UNREAD_TICK] : shown;
}
