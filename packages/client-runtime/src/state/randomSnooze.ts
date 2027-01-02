// oxlint-disable effecttsgo/global-date -- A random wake prefers the user's local daytime.
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import { mSource, msg, type M } from "gt-i18n";
import type { SnoozePreset } from "./threadSettled.ts";

export const RANDOM_SNOOZE_ID = "random";
const RANDOM_SNOOZE_LABEL = msg({ context: "snooze until a random time" })`Random`;
const RANDOM_SNOOZE_DAY_START_HOUR = 8;
const RANDOM_SNOOZE_DAY_END_HOUR = 20;

export function isIndefiniteSnooze(snoozedUntil: string): boolean {
  return Date.parse(snoozedUntil) >= Date.parse(INDEFINITE_SNOOZE_UNTIL);
}

/** Random uses the last timed wake as a placeholder until the user picks it. */
export function withRandomSnooze(
  fixed: readonly SnoozePreset[],
  enabled: boolean | undefined,
  resolve: M,
): readonly SnoozePreset[] {
  if (!enabled) return fixed;
  const timed = fixed.filter((preset) => !isIndefiniteSnooze(preset.snoozedUntil));
  const last = timed.at(-1);
  if (!last || timed.length < 2) return fixed;
  return [
    ...timed,
    {
      id: RANDOM_SNOOZE_ID,
      label: resolve(RANDOM_SNOOZE_LABEL),
      whenLabel: "",
      snoozedUntil: last.snoozedUntil,
    },
    ...fixed.slice(timed.length),
  ];
}

export function pickRandomSnooze(
  input: {
    readonly shown: ReadonlyArray<SnoozePreset>;
    readonly now: Date;
    readonly resolve?: M;
    readonly roll?: () => number;
  },
  formatWake: (wake: Date) => string,
): SnoozePreset | undefined {
  const wakes = input.shown
    .filter((preset) => preset.id !== RANDOM_SNOOZE_ID && !isIndefiniteSnooze(preset.snoozedUntil))
    .map((preset) => Date.parse(preset.snoozedUntil));
  if (wakes.length < 2) return undefined;
  const start = Math.max(Math.min(...wakes), input.now.getTime());
  const end = Math.max(...wakes);
  if (end <= start) return undefined;
  const wake = rollSnoozeWake(start, end, input.roll ?? Math.random);
  return {
    id: RANDOM_SNOOZE_ID,
    label: (input.resolve ?? mSource)(RANDOM_SNOOZE_LABEL),
    whenLabel: formatWake(wake),
    snoozedUntil: wake.toISOString(),
  };
}

/** A whole minute in (start, end], uniform over its daytime hours, or over all of it if it has none. */
function rollSnoozeWake(start: number, end: number, roll: () => number): Date {
  const spans: Array<readonly [number, number]> = [];
  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  for (; day.getTime() < end; day.setDate(day.getDate() + 1)) {
    const from = new Date(day).setHours(RANDOM_SNOOZE_DAY_START_HOUR, 0, 0, 0);
    const to = new Date(day).setHours(RANDOM_SNOOZE_DAY_END_HOUR, 0, 0, 0);
    if (Math.min(to, end) > Math.max(from, start)) {
      spans.push([Math.max(from, start), Math.min(to, end)]);
    }
  }
  if (spans.length === 0) spans.push([start, end]);
  let offset = roll() * spans.reduce((total, [from, to]) => total + to - from, 0);
  for (const [from, to] of spans) {
    if (offset < to - from) return new Date(Math.ceil((from + offset) / 60_000) * 60_000);
    offset -= to - from;
  }
  return new Date(Math.ceil(spans.at(-1)![1] / 60_000) * 60_000);
}
