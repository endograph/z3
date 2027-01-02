/**
 * Pure layout for the Active Threads bubble on the right screen edge and the Attention card.
 * Shapes run `overhang` points past the edge, so the glass rim is cut by the screen, not closed.
 */

export const EDGE_CARD_MARGIN = 12;
export const EDGE_CARD_RADIUS = 28;
/** The docked card leaves this much of the screen on its left. */
export const EDGE_DOCKED_GUTTER = 36;
export const EDGE_MIN_HIT = 44;
/** Width of the strip a pull can start in, on Tide and above and below it. */
export const EDGE_DRAG_WIDTH = 36;
const DRAG_BAND_SHARE = 0.5;
const DRAG_DISTANCE = 32;
const DRAG_FLICK = 0.15;
/** Bots or Workspaces, once picked, closes only on a clear flick back or a return near the edge. */
const PICKED_FLICK = 0.4;
const PICKED_DISTANCE = 16;
/** A flick counts for as far as it would carry the finger in this many milliseconds... */
const TARGET_FLICK_MS = 80;
/** ...if it is at least this steep. A flatter one is a pull to Attention that drifts. */
const TARGET_FLICK_SLOPE = 0.6;

export function shouldStartEdgeDrag(open: boolean, dx: number, dy: number): boolean {
  const distance = open ? dx : -dx;
  return distance > (open ? 8 : 4) && distance > Math.abs(dy) * (open ? 1.25 : 0.5);
}

export function edgeDragProgress(open: boolean, dx: number, span: number): number {
  "worklet";
  return Math.max(0, Math.min(1, (open ? 1 : 0) - dx / Math.max(1, span)));
}

export function edgeOpenAfterDrag(open: boolean, dx: number, vx: number): boolean {
  "worklet";
  if (Math.abs(vx) >= DRAG_FLICK) return vx < 0;
  return open ? dx < DRAG_DISTANCE : dx <= -DRAG_DISTANCE;
}

/** Whether a pull from the edge leaves the card open. Velocities are in points per millisecond. */
export function edgeOpenAfterPull(input: {
  readonly target: EdgeTarget;
  readonly dx: number;
  readonly vx: number;
  readonly vy: number;
  readonly canceled: boolean;
}): boolean {
  "worklet";
  const { dx, vx } = input;
  // A thumb flicking up or down also slides back a little, which is not a wish to close.
  const back = vx > Math.abs(input.vy);
  if (input.target === "attention") {
    return !input.canceled && edgeOpenAfterDrag(false, dx, vx > 0 && !back ? 0 : vx);
  }
  return input.canceled || (dx <= -PICKED_DISTANCE && !(back && vx >= PICKED_FLICK));
}

export function edgeCardOffset(span: number, progress: number): number {
  "worklet";
  return span * (1 - Math.max(0, Math.min(1, progress)));
}

/** What the pulled-out card shows. Up from where the pull began is Bots, down is Workspaces. */
export type EdgeTarget = "attention" | "bots" | "workspaces";

/** Vertical travel, in points, that turns a short pull to Bots or Workspaces. */
export const EDGE_TARGET_ENTER = 30;
/** Back within this much vertical travel returns to Attention. The gap to entering stops flicker. */
export const EDGE_TARGET_EXIT = 16;
/** A thumb swings in an arc, so on a long pull entering takes this share of the horizontal travel. */
export const EDGE_TARGET_DRIFT = 0.35;
/** The most that share can ask for, so the targets stay reachable with the card fully out. */
export const EDGE_TARGET_ENTER_MAX = 60;
/** Entering never takes more than this share of the screen left above or below the start. */
export const EDGE_TARGET_ROOM_SHARE = 0.6;
/** Entering never takes less than this, however little room there is. */
export const EDGE_TARGET_ENTER_MIN = 24;

/** The middle of a tablet is too far for a thumb. */
export const EDGE_TARGET_REACH_MAX = 240;
/** A picked target holds until the finger is this far back over that line, so it does not flicker. */
export const EDGE_TARGET_REACH_SLACK = 24;

/** The target guide appears this long after a pull can pick a target, so a quick flick ends first. */
export const EDGE_GUIDE_DELAY_MS = 140;
/** The guide stays this far from the screen's left edge, however far the finger travels. */
export const EDGE_GUIDE_LEFT = 16;
export const EDGE_GUIDE_WIDTH = 44;
/** Height of one icon's slot in the guide. */
export const EDGE_GUIDE_SLOT = 44;

/** Travel to the middle of the screen, where going up or down starts to pick a target. */
export function edgeTargetReach(windowWidth: number): number {
  "worklet";
  return Math.min(windowWidth / 2, EDGE_TARGET_REACH_MAX);
}

/** Which target a pull is on, from its travel since it began and the target it was on. */
export function resolveEdgeTarget(input: {
  readonly current: EdgeTarget;
  readonly dx: number;
  readonly dy: number;
  /** Screen above and below the point where the pull began. */
  readonly roomAbove: number;
  readonly roomBelow: number;
  /** Horizontal travel before going up or down counts. Without it, it always does. */
  readonly reach?: number;
  /** False without bots: a pull up stays on Attention. */
  readonly bots?: boolean;
}): EdgeTarget {
  "worklet";
  const slack = input.current === "attention" ? 0 : EDGE_TARGET_REACH_SLACK;
  if (input.reach !== undefined && -input.dx < input.reach - slack) return "attention";
  const toward = input.dy < 0 ? "bots" : "workspaces";
  if (toward === "bots" && input.bots === false) return "attention";
  const room = input.dy < 0 ? input.roomAbove : input.roomBelow;
  const reachable = Math.max(EDGE_TARGET_ENTER_MIN, room * EDGE_TARGET_ROOM_SHARE);
  const pastDrift = Math.max(
    EDGE_TARGET_ENTER,
    Math.min(EDGE_TARGET_ENTER_MAX, Math.abs(input.dx) * EDGE_TARGET_DRIFT),
  );
  // Leaving ignores horizontal travel, or pulling further in would drop a target already chosen.
  const threshold =
    input.current === toward
      ? Math.min(EDGE_TARGET_EXIT, reachable * (EDGE_TARGET_EXIT / EDGE_TARGET_ENTER))
      : Math.min(pastDrift, reachable);
  return Math.abs(input.dy) >= threshold ? toward : "attention";
}

/** The target a pull ends on: a steep flick lands where it was heading, not where it was let go. */
export function resolveReleasedEdgeTarget(
  input: Parameters<typeof resolveEdgeTarget>[0] & { readonly vx: number; readonly vy: number },
): EdgeTarget {
  "worklet";
  const { current, dy, vx, vy } = input;
  if (current !== "attention" || dy * vy <= 0) return current;
  if (Math.abs(vy) < Math.abs(vx) * TARGET_FLICK_SLOPE) return current;
  return resolveEdgeTarget({ ...input, dy: dy + vy * TARGET_FLICK_MS });
}

const HEADER_CLEARANCE = 56;
/** Room for a one-line composer above the keyboard. */
const COMPOSER_CLEARANCE = 116;

export interface EdgeRest {
  /** How far the shape reaches in from the edge. */
  readonly visibleWidth: number;
  readonly height: number;
  readonly radius: number;
  readonly overhang: number;
}

export interface EdgeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Vertical centre: mid-screen, or midway between the header and the composer over a keyboard. */
export function resolveEdgeCenterY(input: {
  readonly windowHeight: number;
  readonly topInset: number;
  readonly keyboardHeight: number;
}): number {
  "worklet";
  const middle = input.windowHeight / 2;
  if (input.keyboardHeight <= 0) return middle;
  const top = input.topInset + HEADER_CLEARANCE;
  const bottom = input.windowHeight - input.keyboardHeight - COMPOSER_CLEARANCE;
  return Math.min(middle, Math.max(top + EDGE_MIN_HIT / 2, (top + bottom) / 2));
}

/** Where on the edge a pull can start: half the height the screen has to use, centred on Tide. */
export function resolveEdgeDragBand(input: {
  readonly windowHeight: number;
  readonly topInset: number;
  readonly bottomInset: number;
  readonly keyboardHeight: number;
}): { readonly top: number; readonly height: number } {
  "worklet";
  const usable =
    input.windowHeight - input.topInset - Math.max(input.bottomInset, input.keyboardHeight);
  const height = Math.max(EDGE_MIN_HIT, usable * DRAG_BAND_SHARE);
  return { top: resolveEdgeCenterY(input) - height / 2, height };
}

/** The open card, centred on the bubble as far as the safe area allows. */
export function resolveEdgeCardRect(input: {
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly topInset: number;
  readonly bottomInset: number;
  readonly cardHeight: number;
  readonly docked: boolean;
}): EdgeRect {
  const minY = input.topInset + 8;
  const maxY = input.windowHeight - Math.max(input.bottomInset, 12) - 8 - input.cardHeight;
  const y = Math.max(minY, Math.min(maxY, (input.windowHeight - input.cardHeight) / 2));
  return input.docked
    ? {
        x: EDGE_DOCKED_GUTTER,
        y,
        width: input.windowWidth - EDGE_DOCKED_GUTTER,
        height: input.cardHeight,
      }
    : {
        x: EDGE_CARD_MARGIN,
        y,
        width: input.windowWidth - EDGE_CARD_MARGIN * 2,
        height: input.cardHeight,
      };
}

/** How far the card travels between the edge and its open position. */
export function edgeCardSpan(windowWidth: number, docked: boolean): number {
  return windowWidth - (docked ? EDGE_DOCKED_GUTTER : EDGE_CARD_MARGIN);
}

/** Routes whose content owns the whole right edge. */
const EDGE_TO_EDGE_ROUTES = new Set([
  "ThreadTerminal",
  "ThreadDevicePreview",
  "ThreadBrowserPreview",
  "ThreadAttachment",
  "ThreadMcpApp",
]);

/** Full pages carry the bubble; sheets and headerless screens don't. */
export function edgeBubbleShowsOnRoute(route: {
  readonly name: string;
  readonly presentation?: string | undefined;
  readonly headerShown?: boolean | undefined;
}): boolean {
  if (EDGE_TO_EDGE_ROUTES.has(route.name) || route.headerShown === false) return false;
  return (
    route.presentation === undefined ||
    route.presentation === "card" ||
    route.presentation === "push"
  );
}
