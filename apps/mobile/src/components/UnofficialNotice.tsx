import { useGT } from "gt-react-native";
import type { ColorValue } from "react-native";

import { AppText as Text } from "./ui/AppText";

/** Upstream's trademark policy asks forks to say this prominently (TRADEMARK.md). */
export function UnofficialNotice(props: { readonly color?: ColorValue }) {
  const gt = useGT();
  return (
    <Text
      className="px-2 text-center text-xs text-foreground-muted"
      style={props.color === undefined ? undefined : { color: props.color }}
    >
      {gt`Unofficial fork of ${{ product: "T3 Code" }}. Not affiliated with or endorsed by ${{ company: "T3 Tools, Inc." }}`}
    </Text>
  );
}
