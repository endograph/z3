export const HEADER_FROST_FEATHER = 14;

export const BOTS_AREA_LEFT_PADDING = 16;
export const BOTS_AREA_RIGHT_PADDING = 16;
export const BAR_FACE_GAP = 14;
/** The least room between the last face and the toggle. */
const BOTS_TOGGLE_GAP = 6;
/** Between the faces and the first row. */
const BOTS_AREA_ROWS_GAP = 6;
/** The area's lower end below its rows, where the surface starts to fade. It holds the grabber. */
export const BOTS_AREA_FOOT = 20;

export const MODAL_HEADER_HEIGHT = 48;
export const MODAL_ROW_HEIGHT = 84;
export const MODAL_ROW_MIN_HEIGHT = 84;
export const MODAL_EMPTY_HEIGHT = 84;
export const MODAL_HANDLE_HEIGHT = 24;

export function computePinnedBotsBarHeight(faceSize: number): number {
  return Math.round(faceSize + 20);
}

/** Vertical offset of the avatars (leaves space at bottom for subtle grabber). */
export function computeHeaderRowAvatarOffsetY(faceSize: number): number {
  return Math.max(4, Math.round((computePinnedBotsBarHeight(faceSize) - faceSize - 6) / 2));
}

/** Where the bots area's rows start below its top. */
export function computeBotsAreaRowsTop(faceSize: number): number {
  return computeHeaderRowAvatarOffsetY(faceSize) + faceSize + BOTS_AREA_ROWS_GAP;
}

/** The closed bots area: the faces, and the rows of the bots that need attention, if any. */
export function computeBotsAreaClosedHeight(faceSize: number, rowsHeight: number): number {
  return rowsHeight > 0
    ? computeBotsAreaRowsTop(faceSize) + rowsHeight + BOTS_AREA_FOOT
    : computePinnedBotsBarHeight(faceSize);
}

/** The button at the row's right end. It holds the caret, and the count of bots that don't fit. */
export function botsToggleWidth(overflowCount: number): number {
  return overflowCount > 0 ? 32 + 8 * String(overflowCount).length : 28;
}

/** How many faces fit beside the toggle. */
export function visibleBotFaces(total: number, paneWidth: number, faceSize: number): number {
  const width = paneWidth - BOTS_AREA_LEFT_PADDING - BOTS_AREA_RIGHT_PADDING;
  const fitting = (overflowCount: number) =>
    Math.floor(
      (width - botsToggleWidth(overflowCount) - BOTS_TOGGLE_GAP + BAR_FACE_GAP) /
        (faceSize + BAR_FACE_GAP),
    );
  if (total <= fitting(0)) return total;
  // A longer count takes more room, so start from the most bots it could hide.
  return Math.max(1, Math.min(total - 1, fitting(total - 1)));
}

export function computeStatusRailCurtainMetrics(
  windowHeight: number,
  activeCount: number,
  handleHeight = MODAL_HANDLE_HEIGHT,
  extraHeight = 0,
) {
  const bodyHeight =
    activeCount === 0 ? MODAL_EMPTY_HEIGHT : activeCount * MODAL_ROW_HEIGHT + extraHeight;
  const maxCurtainHeight = Math.min(
    Math.max(240, Math.round(windowHeight * 0.72)),
    MODAL_HEADER_HEIGHT + bodyHeight + handleHeight,
  );
  const scrollViewportHeight = Math.max(
    MODAL_EMPTY_HEIGHT,
    maxCurtainHeight - MODAL_HEADER_HEIGHT - handleHeight,
  );
  return { bodyHeight, maxCurtainHeight, scrollViewportHeight };
}

export const STATUS_ORB_SIZE = 44;
export const STATUS_ORB_SAFE_MARGIN = 8;

export interface StatusOrbPosition {
  readonly xRatio: number;
  readonly yRatio: number;
}

export const DEFAULT_STATUS_ORB_POSITION: StatusOrbPosition = {
  xRatio: 1,
  yRatio: 0.14,
};

export interface StatusOrbBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/** Universal safe-area window bounds shared across every screen so the orb never jumps. */
export function resolveStatusOrbBounds(input: {
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly leftInset: number;
  readonly rightInset: number;
  readonly topInset: number;
  readonly bottomInset: number;
}): StatusOrbBounds {
  const minX = input.leftInset + STATUS_ORB_SAFE_MARGIN;
  const maxX = Math.max(
    minX,
    input.windowWidth - input.rightInset - STATUS_ORB_SIZE - STATUS_ORB_SAFE_MARGIN,
  );
  const minY = input.topInset + STATUS_ORB_SAFE_MARGIN;
  const maxY = Math.max(
    minY,
    input.windowHeight - input.bottomInset - STATUS_ORB_SIZE - STATUS_ORB_SAFE_MARGIN,
  );
  return { minX, maxX, minY, maxY };
}

export function resolveStatusOrbCoordinates(
  position: StatusOrbPosition,
  bounds: StatusOrbBounds,
): { readonly x: number; readonly y: number } {
  const xRatio = Math.max(0, Math.min(1, position.xRatio));
  const yRatio = Math.max(0, Math.min(1, position.yRatio));
  return {
    x: bounds.minX + xRatio * (bounds.maxX - bounds.minX),
    y: bounds.minY + yRatio * (bounds.maxY - bounds.minY),
  };
}

/** Settles a freely dragged orb anywhere inside safe bounds with light momentum (`px/ms`). */
export function settleStatusOrbPosition(input: {
  readonly x: number;
  readonly y: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly bounds: StatusOrbBounds;
}): {
  readonly position: StatusOrbPosition;
  readonly x: number;
  readonly y: number;
} {
  const { bounds } = input;
  const targetX = Math.max(bounds.minX, Math.min(bounds.maxX, input.x + input.velocityX * 55));
  const targetY = Math.max(bounds.minY, Math.min(bounds.maxY, input.y + input.velocityY * 55));
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  return {
    position: {
      xRatio: spanX > 0 ? (targetX - bounds.minX) / spanX : 1,
      yRatio: spanY > 0 ? (targetY - bounds.minY) / spanY : 0,
    },
    x: targetX,
    y: targetY,
  };
}
