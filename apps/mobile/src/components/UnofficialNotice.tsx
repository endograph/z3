import { distribution } from "@t3tools/shared/distribution";
import type { ColorValue } from "react-native";

import { AppText as Text } from "./ui/AppText";

/** TRADEMARK.md asks forks to say this prominently. */
export function UnofficialNotice(props: { readonly color?: ColorValue }) {
  if (!distribution) return null;
  return (
    <Text
      className="mt-4 px-2 text-center text-xs text-foreground-muted"
      style={props.color === undefined ? undefined : { color: props.color }}
    >
      {distribution.notice}
    </Text>
  );
}
