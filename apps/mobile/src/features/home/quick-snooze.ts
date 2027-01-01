import { useMemo } from "react";
import type { useGT } from "gt-react-native";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";

/** A leading swipe dismisses to the right. A trailing swipe dismisses to the left. */
export function swipeDismissTarget(translation: number, width: number) {
  "worklet";
  return translation > 0 ? Math.max(translation, width) : Math.min(translation, -width);
}

function quickSnoozeLabel(gt: ReturnType<typeof useGT>, title: string, option: string) {
  return gt`Snooze ${{ title }}: ${{ option }}`;
}

export function useQuickSnooze(
  gt: ReturnType<typeof useGT>,
  title: string,
  quickSnoozePreset: SnoozePreset | undefined,
  handleMenuAction: (event: { readonly nativeEvent: { readonly event: string } }) => void,
  rowAccessibilityActions: readonly { name: string; label: string }[],
) {
  const leadingAction = useMemo(
    () =>
      quickSnoozePreset === undefined
        ? undefined
        : {
            accessibilityLabel: quickSnoozeLabel(gt, title, quickSnoozePreset.label),
            icon: quickSnoozePreset.id === "random" ? ("shuffle" as const) : ("clock" as const),
            label: quickSnoozePreset.label,
            onPress: () =>
              handleMenuAction({ nativeEvent: { event: `snooze:${quickSnoozePreset.id}` } }),
          },
    [gt, handleMenuAction, quickSnoozePreset, title],
  );
  const accessibilityActions = useMemo(
    () =>
      leadingAction === undefined
        ? rowAccessibilityActions
        : [
            ...rowAccessibilityActions,
            { name: "quickSnooze", label: leadingAction.accessibilityLabel },
          ],
    [leadingAction, rowAccessibilityActions],
  );

  return { leadingAction, accessibilityActions };
}
