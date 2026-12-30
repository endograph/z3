/**
 * How far a phone's bots area opens, how it follows a finger and how the thread list under it
 * moves along. Distances are in points, velocities in points per second. The functions are
 * worklets because apps/mobile runs them on the UI thread for every frame of a drag.
 */

/** The furthest the area gives way when it is pulled past its open height. */
const MAX_OVERPULL = 36;
/** A pull this long moves the area to the end it was pulled towards. */
const RELEASE_DISTANCE = 48;
/** A release this fast goes where the finger was going, however short the pull. */
const FLICK_VELOCITY = 300;

/** How far the closed area stretches to show every row, or as many as fit in `available`. */
export function botsAreaExtent(input: {
  readonly rowCount: number;
  readonly rowHeight: number;
  /** What the open area adds around its rows, less what the closed one already shows. */
  readonly chrome: number;
  /** The room between the closed area and the lowest place its edge may go. */
  readonly available: number;
}): { readonly extent: number; readonly rowsScroll: boolean } {
  const wanted = input.rowCount * input.rowHeight + input.chrome;
  const extent = Math.max(0, Math.min(wanted, input.available));
  return { extent, rowsScroll: wanted > extent };
}

/** The stretch for a finger that would put the edge at `target`: exact, with give past the end. */
export function botsAreaStretch(target: number, extent: number): number {
  "worklet";
  if (target <= 0) return 0;
  if (target <= extent) return target;
  const over = target - extent;
  return extent + (over * MAX_OVERPULL) / (over + MAX_OVERPULL * 2);
}

/** Whether a release leaves the area open. A short, slow pull changes nothing. */
export function botsAreaOpensOnRelease(input: {
  readonly stretch: number;
  /** The stretch when the finger took hold, which is part of the way for an area caught moving. */
  readonly startStretch: number;
  readonly extent: number;
  /** Positive while the finger moves down. */
  readonly velocity: number;
  /** Whether the area was open, or on its way there, before the pull. */
  readonly wasOpen: boolean;
}): boolean {
  "worklet";
  if (input.stretch <= 0) return false;
  if (Math.abs(input.velocity) > FLICK_VELOCITY) return input.velocity > 0;
  const travel = input.stretch - input.startStretch;
  if (Math.abs(travel) >= Math.min(RELEASE_DISTANCE, input.extent / 2)) return travel > 0;
  return input.wasOpen;
}

/**
 * How far the area pushes the threads down. The list starts with `previewHeight` of rows for bots
 * that need attention. The area shows those bots too, so its edge covers them before it reaches
 * the first thread.
 */
export function botsAreaListShift(stretch: number, previewHeight: number): number {
  "worklet";
  return Math.max(0, stretch - previewHeight);
}

/**
 * The scroll offset that keeps a list with its top at `-inset - shift` right under the area as
 * `shift` changes. A list at its top moves along; one scrolled further stays put until its top
 * would leave a gap.
 */
export function botsAreaListOffset(input: {
  readonly offset: number;
  readonly inset: number;
  readonly previousShift: number;
  readonly shift: number;
}): number {
  "worklet";
  const top = -input.inset - input.shift;
  const wasAtTop = input.offset <= -input.inset - input.previousShift + 1;
  return wasAtTop ? top : Math.max(input.offset, top);
}
