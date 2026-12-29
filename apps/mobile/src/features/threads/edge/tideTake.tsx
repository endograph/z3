/** Tide: bare ticks on the edge, one per active thread. A new one springs in from the side. */
import { TIDE_TICK, TIDE_TICK_PITCH } from "@t3tools/shared/statusSizing";
import { View } from "react-native";
import Reanimated, {
  Easing,
  LinearTransition,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { cn } from "../../../lib/cn";
import { BOT_DOT_CLASS_NAME, DelegatingHalves } from "../PinnedBotsBar";
import type { EdgeContentProps, EdgeTake } from "./edgeTake";
import { MAX_TICKS, resolveShownTicks } from "./edgeTicks";

const TICK_STYLE = { width: TIDE_TICK.thickness, height: TIDE_TICK.length };
const REST_WIDTH = 8;
/** Room for every tick, so the strip never resizes and only the ticks themselves move. */
const REST_HEIGHT = 20 + (MAX_TICKS + 1) * TIDE_TICK_PITCH;
/** Far enough right to start past the edge. */
const OFFSCREEN = 14;
/** How far a new tick darts in before it settles at rest. */
const OVERSHOOT = -4;
const STAGGER_MS = 30;

const SETTLE_SPRING = { damping: 25, stiffness: 320, mass: 0.7 } as const;
const MOVE = LinearTransition.springify().damping(26).stiffness(240).mass(0.8);

function slideIn(index: number) {
  return () => {
    "worklet";
    const delay = index * STAGGER_MS;
    return {
      initialValues: { transform: [{ translateX: OFFSCREEN }, { scaleY: 0.5 }] },
      animations: {
        transform: [
          {
            translateX: withDelay(
              delay,
              withSequence(
                withTiming(OVERSHOOT, { duration: 150, easing: Easing.out(Easing.cubic) }),
                withSpring(0, SETTLE_SPRING),
              ),
            ),
          },
          { scaleY: withDelay(delay, withSpring(1, SETTLE_SPRING)) },
        ],
      },
    };
  };
}

function slideOut() {
  "worklet";
  return {
    initialValues: { transform: [{ translateX: 0 }] },
    animations: {
      transform: [
        { translateX: withTiming(OFFSCREEN, { duration: 200, easing: Easing.in(Easing.quad) }) },
      ],
    },
  };
}

function TideContent(props: EdgeContentProps) {
  const ticks = resolveShownTicks(props.ticks);
  return (
    // Fixed size: the layer resizes its box every frame of a press, which would restart the ticks' moves.
    <View
      className="absolute top-0 left-0 items-center justify-center"
      style={{ width: REST_WIDTH, height: REST_HEIGHT, gap: TIDE_TICK.gap }}
    >
      {ticks.length === 0 ? (
        <Reanimated.View key="idle" entering={slideIn(0)} exiting={slideOut} layout={MOVE}>
          <View className="rounded-full bg-foreground-muted opacity-40" style={TICK_STYLE} />
        </Reanimated.View>
      ) : null}
      {ticks.map((tick, index) => (
        // A thread that changes status leaves and comes back in its new colour.
        <Reanimated.View
          key={`${tick.key}:${tick.status}`}
          entering={slideIn(index)}
          exiting={slideOut}
          layout={MOVE}
        >
          <View
            className={cn("overflow-hidden rounded-full", BOT_DOT_CLASS_NAME[tick.status])}
            style={TICK_STYLE}
          >
            <DelegatingHalves status={tick.status} />
          </View>
        </Reanimated.View>
      ))}
    </View>
  );
}

export const tideTake: EdgeTake = {
  id: "tide",
  pool: true,
  bare: true,
  draggable: true,
  docked: false,
  scrollTuck: 0,
  rest: { visibleWidth: REST_WIDTH, height: REST_HEIGHT, radius: 8, overhang: 20 },
  Content: TideContent,
};
