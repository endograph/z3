/** The pill by the left edge during a pull: Bots above, Attention level, Workspaces below, the current one lit. */
import { useWindowDimensions, View } from "react-native";
import Reanimated, { useAnimatedStyle, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { type AppSymbolName, SymbolView } from "../../../components/ui/AppSymbol";
import {
  EDGE_GUIDE_SLOT,
  EDGE_GUIDE_LEFT,
  EDGE_GUIDE_WIDTH,
  type EdgeTarget,
} from "./edgeGeometry";
import type { EdgePull } from "./useEdgePull";

export const EDGE_TARGET_ICONS = {
  bots: "robot",
  attention: "circle.dashed",
  workspaces: "square.grid.2x2",
} as const satisfies Record<EdgeTarget, AppSymbolName>;

const TARGETS = ["bots", "attention", "workspaces"] as const satisfies ReadonlyArray<EdgeTarget>;
const SCREEN_MARGIN = 8;
const LIT_INSET = 4;

export function EdgeTargetGuide(props: {
  readonly pull: EdgePull;
  readonly target: EdgeTarget;
  /** False leaves out the slot above Attention. */
  readonly bots: boolean;
}) {
  const { page, guideOpacity, startY } = props.pull;
  const { height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const targets = props.bots ? TARGETS : TARGETS.slice(1);
  const height = EDGE_GUIDE_SLOT * targets.length;
  /** Slots above Attention's. */
  const above = targets.length - 2;
  const minTop = insets.top + SCREEN_MARGIN;
  const maxTop = windowHeight - insets.bottom - SCREEN_MARGIN - height;
  const pillStyle = useAnimatedStyle(() => ({
    opacity: guideOpacity.get(),
    transform: [
      // Level with where the pull began, so each icon lies the way the finger has to go.
      {
        translateY: Math.max(
          minTop,
          Math.min(maxTop, startY.get() - (above + 0.5) * EDGE_GUIDE_SLOT),
        ),
      },
    ],
  }));
  const litStyle = useAnimatedStyle(() => {
    const at = reduceMotion ? Math.round(page.get()) : page.get();
    return { transform: [{ translateY: (at + above) * EDGE_GUIDE_SLOT }] };
  });

  return (
    <Reanimated.View
      pointerEvents="none"
      accessibilityElementsHidden
      className="absolute top-0 rounded-full border border-border bg-screen"
      style={[{ left: EDGE_GUIDE_LEFT, width: EDGE_GUIDE_WIDTH, height }, pillStyle]}
    >
      <Reanimated.View
        className="absolute rounded-full bg-foreground"
        style={[
          {
            // The border takes a point from each side of the box these are laid out in.
            top: LIT_INSET - 1,
            left: LIT_INSET - 1,
            width: EDGE_GUIDE_WIDTH - LIT_INSET * 2,
            height: EDGE_GUIDE_SLOT - LIT_INSET * 2,
          },
          litStyle,
        ]}
      />
      <View className="absolute" style={{ top: -1, left: -1 }}>
        {targets.map((target) => (
          <View
            key={target}
            className="items-center justify-center"
            style={{ width: EDGE_GUIDE_WIDTH, height: EDGE_GUIDE_SLOT }}
          >
            <SymbolView
              name={EDGE_TARGET_ICONS[target]}
              size={18}
              tintColorClassName={
                target === props.target ? "accent-screen" : "accent-foreground-muted"
              }
              type="monochrome"
            />
          </View>
        ))}
      </View>
    </Reanimated.View>
  );
}
