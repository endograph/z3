export const HEADER_FROST_FEATHER = 14;

export const BOTS_AREA_LEFT_PADDING = 16;
export const BOTS_AREA_RIGHT_PADDING = 16;
export const BAR_FACE_GAP = 14;
/** The least room between the last face and the toggle. */
export const BOTS_TOGGLE_GAP = 6;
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
