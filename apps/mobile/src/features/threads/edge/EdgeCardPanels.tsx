/** The card's three bodies, stacked Bots, Attention, Workspaces. Changing target slides the stack. */
import type { ReactNode } from "react";
import { View } from "react-native";
import Reanimated, {
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
} from "react-native-reanimated";

import type { EdgeTarget } from "./edgeGeometry";

export function EdgeCardPanels(props: {
  readonly page: SharedValue<number>;
  readonly target: EdgeTarget;
  readonly attentionHeight: number;
  readonly botsHeight: number;
  readonly workspacesHeight: number;
  readonly attention: ReactNode;
  readonly bots: ReactNode;
  readonly workspaces: ReactNode;
}) {
  const { page, target, attentionHeight, botsHeight } = props;
  const reduceMotion = useReducedMotion();
  const botsStyle = useAnimatedStyle(() => {
    const shown = Math.max(0, -page.get());
    return reduceMotion
      ? { opacity: shown, transform: [{ translateY: 0 }] }
      : { opacity: 1, transform: [{ translateY: (shown - 1) * botsHeight }] };
  });
  const attentionStyle = useAnimatedStyle(() => {
    const at = page.get();
    return reduceMotion
      ? { opacity: 1 - Math.abs(at), transform: [{ translateY: 0 }] }
      : {
          opacity: 1,
          transform: [{ translateY: at < 0 ? -at * botsHeight : -at * attentionHeight }],
        };
  });
  const workspacesStyle = useAnimatedStyle(() => {
    const at = page.get();
    const shown = Math.max(0, at);
    return reduceMotion
      ? { opacity: shown, transform: [{ translateY: 0 }] }
      : {
          opacity: 1,
          transform: [
            { translateY: (1 - shown) * attentionHeight + Math.max(0, -at) * botsHeight },
          ],
        };
  });
  const panel = (
    name: EdgeTarget,
    height: number,
    style: ReturnType<typeof useAnimatedStyle>,
    children: ReactNode,
  ) => (
    <Reanimated.View
      pointerEvents={target === name ? "auto" : "none"}
      accessibilityElementsHidden={target !== name}
      className="absolute top-0 right-0 left-0"
      style={[{ height }, style]}
    >
      {children}
    </Reanimated.View>
  );
  return (
    <View className="flex-1 overflow-hidden">
      {panel("attention", attentionHeight, attentionStyle, props.attention)}
      {panel("bots", botsHeight, botsStyle, props.bots)}
      {panel("workspaces", props.workspacesHeight, workspacesStyle, props.workspaces)}
    </View>
  );
}
