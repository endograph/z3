import { Pressable } from "react-native";

import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";

/** A header button that shows how many things are behind it. */
export function HeaderCountButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly count: number;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      className="min-h-11 min-w-11 flex-row items-center justify-center gap-1 px-2 active:opacity-60 android:min-h-12"
    >
      <SymbolView name={props.icon} size={18} tintColorClassName="accent-foreground" />
      {props.count === 0 ? null : (
        <AppText className="font-t3-medium text-sm tabular-nums text-foreground">
          {props.count}
        </AppText>
      )}
    </Pressable>
  );
}
