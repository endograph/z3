/**
 * Pure layout and screen-space shared-element flight geometry for the unified frosted header bots
 * row and the floating Liquid Glass modal it morphs into on pull-down.
 */

export const STATUS_MODAL_MARGIN_X = 12;
export const STATUS_MODAL_DROP_Y = 10;
export const STATUS_MODAL_RADIUS = 28;
export const HEADER_FROST_FEATHER = 14;

export const BOTS_AREA_LEFT_PADDING = 16;
export const BOTS_AREA_RIGHT_PADDING = 16;
export const BAR_FACE_GAP = 14;
const DEFAULT_BAR_SLOTS = 7;

export const MODAL_HEADER_HEIGHT = 48;
export const MODAL_ROW_HEIGHT = 96;
export const MODAL_ROW_MIN_HEIGHT = 96;
export const MODAL_EMPTY_HEIGHT = 84;
export const MODAL_HANDLE_HEIGHT = 24;
export const MODAL_ROW_AVATAR_X = 17;
export const MODAL_ROW_AVATAR_SIZE = 30;
export const MODAL_ROW_AVATAR_Y_OFFSET = 12;

export function computePinnedBotsBarHeight(faceSize: number, rows = 1): number {
  return Math.round(faceSize + 20 + (rows - 1) * (faceSize + BAR_FACE_GAP));
}

/** Vertical offset of the first row of avatars (leaves space at bottom for subtle grabber). */
export function computeHeaderRowAvatarOffsetY(faceSize: number): number {
  return Math.max(4, Math.round((computePinnedBotsBarHeight(faceSize) - faceSize - 6) / 2));
}

/** How many fixed avatar slots fit inside the Bots zone of the header row. */
export function pinnedBotsBarSlotCapacity(botsAreaWidth: number, faceSize: number): number {
  if (!Number.isFinite(botsAreaWidth) || botsAreaWidth <= 0) return DEFAULT_BAR_SLOTS;
  const available = botsAreaWidth - BOTS_AREA_LEFT_PADDING - BOTS_AREA_RIGHT_PADDING;
  if (available < faceSize) return 1;
  return Math.max(1, Math.floor((available - faceSize) / (faceSize + BAR_FACE_GAP)) + 1);
}

export function computeStatusRailCurtainMetrics(windowHeight: number, activeCount: number) {
  const bodyHeight = activeCount === 0 ? MODAL_EMPTY_HEIGHT : activeCount * MODAL_ROW_HEIGHT;
  const maxCurtainHeight = Math.min(
    Math.max(240, Math.round(windowHeight * 0.72)),
    MODAL_HEADER_HEIGHT + bodyHeight + MODAL_HANDLE_HEIGHT,
  );
  const scrollViewportHeight = Math.max(
    MODAL_EMPTY_HEIGHT,
    maxCurtainHeight - MODAL_HEADER_HEIGHT - MODAL_HANDLE_HEIGHT,
  );
  return { bodyHeight, maxCurtainHeight, scrollViewportHeight };
}

export interface BotFlightSlot {
  readonly index: number;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly toScale: number;
  readonly isOverflow: boolean;
  readonly visibleInModal: boolean;
  readonly staggerDelay: number;
}

/** Computes pixel-exact screen-local start (header row) and end (glass modal row) flight coords. */
export function computeBotFlightSlots(input: {
  readonly botCount: number;
  readonly visibleCount: number;
  readonly slotsPerRow: number;
  readonly faceSize: number;
  readonly topInset: number;
  readonly scrollOffsetY: number;
  readonly scrollViewportHeight: number;
}): ReadonlyArray<BotFlightSlot> {
  const {
    botCount,
    visibleCount,
    slotsPerRow,
    faceSize,
    topInset,
    scrollOffsetY,
    scrollViewportHeight,
  } = input;
  const railAvatarY = topInset + computeHeaderRowAvatarOffsetY(faceSize);
  const pitch = faceSize + BAR_FACE_GAP;
  const modalTop = topInset + STATUS_MODAL_DROP_Y;
  const modalAvatarX = STATUS_MODAL_MARGIN_X + MODAL_ROW_AVATAR_X;
  const toScale = faceSize > 0 ? MODAL_ROW_AVATAR_SIZE / faceSize : 1;
  const slots: BotFlightSlot[] = [];
  for (let index = 0; index < botCount; index += 1) {
    const isOverflow = index >= visibleCount;
    // Bots without a face of their own fly out of the `+N` slot after the last one.
    const railSlot = Math.min(index, visibleCount);
    const toY =
      modalTop +
      MODAL_HEADER_HEIGHT +
      index * MODAL_ROW_HEIGHT +
      MODAL_ROW_AVATAR_Y_OFFSET -
      scrollOffsetY;
    const visibleInModal =
      toY + MODAL_ROW_AVATAR_SIZE > modalTop + MODAL_HEADER_HEIGHT &&
      toY < modalTop + MODAL_HEADER_HEIGHT + scrollViewportHeight;
    slots.push({
      index,
      fromX: BOTS_AREA_LEFT_PADDING + (railSlot % slotsPerRow) * pitch,
      fromY: railAvatarY + Math.floor(railSlot / slotsPerRow) * pitch,
      toX: modalAvatarX,
      toY,
      toScale,
      isOverflow,
      visibleInModal,
      staggerDelay: Math.min(0.18, index * 0.028),
    });
  }
  return slots;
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
