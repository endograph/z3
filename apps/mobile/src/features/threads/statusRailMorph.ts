export const HEADER_FROST_FEATHER = 14;

export const BOTS_AREA_LEFT_PADDING = 16;
export const BOTS_AREA_RIGHT_PADDING = 16;
export const BAR_FACE_GAP = 14;
const DEFAULT_BAR_SLOTS = 7;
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

/** How many fixed avatar slots fit inside the Bots zone of the header row. */
export function pinnedBotsBarSlotCapacity(botsAreaWidth: number, faceSize: number): number {
  if (!Number.isFinite(botsAreaWidth) || botsAreaWidth <= 0) return DEFAULT_BAR_SLOTS;
  const available = botsAreaWidth - BOTS_AREA_LEFT_PADDING - BOTS_AREA_RIGHT_PADDING;
  if (available < faceSize) return 1;
  return Math.max(1, Math.floor((available - faceSize) / (faceSize + BAR_FACE_GAP)) + 1);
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
