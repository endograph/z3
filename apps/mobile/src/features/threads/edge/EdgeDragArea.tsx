/**
 * Lets a pull from the right edge start well above and below Tide's ticks. The gesture sits on the
 * screens themselves, not on a view over them, so taps, scrolls and right swipes that start in the
 * strip still reach what is under it.
 */
import { createContext, type ReactNode, use, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import {
  GestureDetector,
  type PanGesture,
  type PanGestureConfig,
  usePanGesture,
} from "react-native-gesture-handler";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { runOnJS, type SharedValue, useDerivedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  EDGE_DRAG_WIDTH,
  edgeDragProgress,
  edgeOpenAfterDrag,
  resolveEdgeDragBand,
} from "./edgeGeometry";

export interface EdgeDrag {
  readonly enabled: boolean;
  /** How far the card travels from the edge to its open position. */
  readonly span: number;
  readonly progress: SharedValue<number>;
  readonly onStart: () => void;
  readonly onEnd: (open: boolean) => void;
}

export const EdgeDragContext = createContext<EdgeDrag | null>(null);

const EdgeDragGestureContext = createContext<PanGesture | undefined>(undefined);

/** For a row's own swipe to wait on: a fast flick would otherwise move both. */
export function useEdgeDragGesture(): PanGesture | undefined {
  return use(EdgeDragGestureContext);
}

/** Wraps content that reaches the bottom of the window. One that stops short of its sides has no edge. */
export function EdgeDragArea(props: { readonly children: ReactNode }) {
  const drag = use(EdgeDragContext);
  return drag === null ? (
    props.children
  ) : (
    <EdgeDragDetector drag={drag}>{props.children}</EdgeDragDetector>
  );
}

function EdgeDragDetector(props: { readonly drag: EdgeDrag; readonly children: ReactNode }) {
  const { enabled, span, progress, onStart, onEnd } = props.drag;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [size, setSize] = useState({ width: windowWidth, height: windowHeight });
  const insets = useSafeAreaInsets();
  const { height: keyboardOffset } = useReanimatedKeyboardAnimation();
  const hitSlop = useDerivedValue(() => {
    const band = resolveEdgeDragBand({
      windowHeight,
      topInset: insets.top,
      bottomInset: insets.bottom,
      keyboardHeight: -keyboardOffset.get(),
    });
    return {
      right: 0,
      width: EDGE_DRAG_WIDTH,
      top: windowHeight - size.height - band.top,
      bottom: band.top + band.height - windowHeight,
    };
  });
  const gesture = usePanGesture({
    enabled: enabled && size.width >= windowWidth,
    // Gesture Handler takes a shared hit slop, but its types only allow shared numbers.
    hitSlop: hitSlop as unknown as PanGestureConfig["hitSlop"],
    maxPointers: 1,
    activeOffsetX: [-5, Number.MAX_SAFE_INTEGER],
    failOffsetX: [-Number.MAX_SAFE_INTEGER, 4],
    failOffsetY: [-10, 10],
    onActivate: () => {
      runOnJS(onStart)();
    },
    onUpdate: (event) => {
      progress.set(edgeDragProgress(false, event.translationX, span));
    },
    onDeactivate: (event) => {
      // Gesture Handler reports points per second, PanResponder points per millisecond.
      runOnJS(onEnd)(
        !event.canceled && edgeOpenAfterDrag(false, event.translationX, event.velocityX / 1000),
      );
    },
  });
  return (
    <EdgeDragGestureContext value={gesture}>
      <GestureDetector gesture={gesture}>
        <View
          collapsable={false}
          className="flex-1"
          onLayout={(event) => setSize(event.nativeEvent.layout)}
        >
          {props.children}
        </View>
      </GestureDetector>
    </EdgeDragGestureContext>
  );
}
