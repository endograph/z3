import type { DesktopUpdateStatusIconState } from "./DesktopUpdateStatusIcon";

// foxnet: a waiting update shouldn't pull the eye, so the sidebar's update
// button keeps its idle look until it is hovered, focused or open, and only
// then shows the update's icon. A download the user started (an action is
// pending) stays visible, and so does an update check.
export function isQuietUpdateStatus(
  status: DesktopUpdateStatusIconState,
  actionPending: boolean,
): boolean {
  if (status === "downloading") return !actionPending;
  return status === "available" || status === "downloaded" || status === "everything";
}

// Tailwind variants that reveal a quiet update, keyed to the button's
// `group/update-button`; `data-popup-open` covers the release-notes popover.
export const QUIET_UPDATE_HIDE =
  "contents group-hover/update-button:hidden group-focus-visible/update-button:hidden group-data-[popup-open]/update-button:hidden";
export const QUIET_UPDATE_SHOW =
  "hidden group-hover/update-button:contents group-focus-visible/update-button:contents group-data-[popup-open]/update-button:contents";
