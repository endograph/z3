import { useMemo } from "react";
import { useWindowDimensions } from "react-native";
import {
  Easing,
  ReduceMotion,
  runOnJS,
  type SharedValue,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  EDGE_GUIDE_DELAY_MS,
  edgeDragProgress,
  edgeOpenAfterPull,
  edgeTargetReach,
  type EdgeTarget,
  resolveEdgeTarget,
  resolveReleasedEdgeTarget,
} from "./edgeGeometry";

/** Bots waits above Attention and Workspaces below it. */
const PAGE: Record<EdgeTarget, number> = { bots: -1, attention: 0, workspaces: 1 };
const PAGE_MS = 220;
const GUIDE_FADE_MS = 140;

/** One pull from the edge, whichever view it began on. `begin`, `move` and `end` run on the UI thread. */
export interface EdgePull {
  /** Eases to the current target's page: -1 Bots, 0 Attention, 1 Workspaces. */
  readonly page: SharedValue<number>;
  readonly guideOpacity: SharedValue<number>;
  readonly startY: SharedValue<number>;
  /** Where the finger is, down the window. */
  readonly begin: (y: number) => void;
  /** Travel since `begin`. */
  readonly move: (dx: number, dy: number) => void;
  /** Velocities are in points per millisecond. */
  readonly end: (pull: {
    readonly dx: number;
    readonly dy: number;
    readonly vx: number;
    readonly vy: number;
    readonly canceled: boolean;
  }) => void;
  /** Turns the card to a target with no pull. Runs on either thread. */
  readonly show: (target: EdgeTarget, animated: boolean) => void;
}

/** The callbacks must keep their identity, or a render mid-pull would replace the gesture. */
export function useEdgePull(input: {
  /** How far the card travels from the edge to its open position. */
  readonly span: number;
  /** Without bots a pull up stays on Attention. */
  readonly bots: boolean;
  readonly progress: SharedValue<number>;
  readonly onStart: () => void;
  readonly onTarget: (target: EdgeTarget) => void;
  readonly onEnd: (open: boolean, target: EdgeTarget) => void;
}): EdgePull {
  const { span, bots, progress, onStart, onTarget, onEnd } = input;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const { top: topInset, bottom: bottomInset } = useSafeAreaInsets();
  const target = useSharedValue<EdgeTarget>("attention");
  const page = useSharedValue(0);
  const guideOpacity = useSharedValue(0);
  const guideShown = useSharedValue(false);
  const startY = useSharedValue(0);

  return useMemo(() => {
    const reach = edgeTargetReach(windowWidth);
    const show = (next: EdgeTarget, animated: boolean) => {
      "worklet";
      target.set(next);
      page.set(
        animated
          ? // Under Reduce Motion the panels crossfade on this value instead of sliding.
            withTiming(PAGE[next], {
              duration: PAGE_MS,
              easing: Easing.out(Easing.cubic),
              reduceMotion: ReduceMotion.Never,
            })
          : PAGE[next],
      );
    };
    const fadeGuide = (to: 0 | 1) => {
      "worklet";
      return withTiming(to, { duration: GUIDE_FADE_MS, reduceMotion: ReduceMotion.Never });
    };
    const begin = (y: number) => {
      "worklet";
      startY.set(y);
      guideShown.set(false);
      guideOpacity.set(0);
      show("attention", false);
      runOnJS(onStart)();
    };
    const bounds = () => {
      "worklet";
      return {
        roomAbove: startY.get() - topInset,
        roomBelow: windowHeight - bottomInset - startY.get(),
        reach,
        bots,
      };
    };
    const move = (dx: number, dy: number) => {
      "worklet";
      progress.set(edgeDragProgress(false, dx, span));
      const current = target.get();
      const next = resolveEdgeTarget({ current, dx, dy, ...bounds() });
      if (next !== current) {
        show(next, true);
        guideShown.set(true);
        guideOpacity.set(fadeGuide(1));
        runOnJS(onTarget)(next);
      } else if (!guideShown.get() && -dx >= reach) {
        guideShown.set(true);
        guideOpacity.set(withDelay(EDGE_GUIDE_DELAY_MS, fadeGuide(1), ReduceMotion.Never));
      }
    };
    const end: EdgePull["end"] = (pull) => {
      "worklet";
      guideOpacity.set(fadeGuide(0));
      const current = target.get();
      const next = pull.canceled
        ? current
        : resolveReleasedEdgeTarget({ current, ...pull, ...bounds() });
      if (next !== current) {
        show(next, true);
        runOnJS(onTarget)(next);
      }
      runOnJS(onEnd)(edgeOpenAfterPull({ target: next, ...pull }), next);
    };
    return { page, guideOpacity, startY, begin, move, end, show };
  }, [
    bots,
    bottomInset,
    guideOpacity,
    guideShown,
    onEnd,
    onStart,
    onTarget,
    page,
    progress,
    span,
    startY,
    target,
    topInset,
    windowHeight,
    windowWidth,
  ]);
}
