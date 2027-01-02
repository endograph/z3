import type { ColorValue } from "react-native";

import type { AppSymbolName } from "./AppSymbol";

export interface IconButtonProps {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly variant?: "standard" | "primary" | "tonal" | "danger";
  readonly tintColorClassName?: string;
  /** Android only. Takes the place of `tintColorClassName` while enabled. */
  readonly tintColor?: ColorValue;
  /** Android only. */
  readonly iconScale?: number;
}
