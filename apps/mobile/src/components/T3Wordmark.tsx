import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

/** Z3's mark. It keeps upstream's name and props so its callers stay unpatched. */
export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 60 / 48;
  return (
    <Svg
      accessibilityLabel="Z3"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 8 60 48"
    >
      <ThemedPath
        d="M4 29.3 C10.5 27.2 16.3 22.4 21.5 16.5 C26.2 11.2 33.8 10.2 38.2 13.0 C42.4 15.7 41.8 21.4 36.2 25.0 C33.2 26.9 29.8 28.0 26.8 28.8 C35.5 29.2 41.8 34.0 39.8 42.2 C37.8 50.2 28.5 54.4 21.6 52.6 C16.0 51.1 16.4 44.6 23.4 40.4 C30.5 36.1 41 33.2 56 32"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="none"
        stroke="currentColor"
        strokeWidth={5.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
