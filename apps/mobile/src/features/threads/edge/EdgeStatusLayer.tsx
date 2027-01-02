import { GlassContainer } from "expo-glass-effect";
import * as Haptics from "expo-haptics";
import { type ReactNode, useEffect, useMemo } from "react";
import { PanResponder, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Reanimated, {
  Easing,
  Extrapolation,
  interpolate,
  runOnUI,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useStableCallback } from "../../../lib/useStableCallback";
import { GlassSurface } from "../../../components/ui/GlassSurface";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../../native/native-glass";
import { type EdgeActivity } from "./edgeActivity";
import {
  EDGE_CARD_RADIUS,
  EDGE_DRAG_WIDTH,
  EDGE_MIN_HIT,
  type EdgeTarget,
  edgeCardOffset,
  edgeDragProgress,
  edgeOpenAfterDrag,
  shouldStartEdgeDrag,
  resolveEdgeCardRect,
  resolveEdgeCenterY,
} from "./edgeGeometry";
import type { EdgeTake } from "./edgeTake";
import { EdgeTargetGuide } from "./EdgeTargetGuide";
import type { EdgeTick } from "./edgeTicks";
import type { EdgePull } from "./useEdgePull";

const AnimatedGlassSurface = Reanimated.createAnimatedComponent(GlassSurface);

const REST_SPRING = { damping: 25, stiffness: 240, mass: 0.8 } as const;
const FADE = { duration: 180, easing: Easing.out(Easing.quad) } as const;
const POOL_MERGE_SPACING = 26;
const POOL_WIDTH = 40;
/** Hidden, the bubble rests this far past the edge, beyond the merge. */
const HIDDEN_OFFSET = 34;
/** Touches here never reach the screen below, so it stays short; `EdgeDragArea` takes pulls beyond it. */
const DRAG_HEIGHT = 150;
function createPanResponder(config: Parameters<typeof PanResponder.create>[0]) {
  return PanResponder.create(config);
}

export function EdgeStatusLayer(props: {
  readonly take: EdgeTake;
  /** One per active thread, the most urgent first. */
  readonly ticks: ReadonlyArray<EdgeTick>;
  /** False on screens without the bubble; it slides out past the edge. */
  readonly visible: boolean;
  readonly activity: EdgeActivity;
  readonly open: boolean;
  /** 0 is the bubble, 1 the card. Owned by the host, which springs it on open and close. */
  readonly progress: SharedValue<number>;
  /** The pull that drags the card out, shared with `EdgeDragArea`. */
  readonly pull: EdgePull;
  readonly target: EdgeTarget;
  /** Whether a pull can go up to Bots. */
  readonly bots: boolean;
  /** The card's height on each target. */
  readonly attentionHeight: number;
  readonly botsHeight: number;
  readonly workspacesHeight: number;
  readonly accessibilityLabel: string;
  readonly accessibilityHint: string;
  /** Other places Tide can go, for VoiceOver, which can't pull to them. */
  readonly accessibilityActions: ReadonlyArray<{ readonly name: string; readonly label: string }>;
  readonly onAccessibilityAction: (name: string) => void;
  readonly onOpen: () => void;
  /** The open card was dragged, or VoiceOver asked to leave it. */
  readonly onCardDragEnd: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const { take, progress, open } = props;
  const { begin, move, end, page } = props.pull;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const { height: keyboardOffset } = useReanimatedKeyboardAnimation();
  const { rest } = take;
  const cardRect = (cardHeight: number) =>
    resolveEdgeCardRect({
      windowWidth,
      windowHeight,
      topInset: insets.top,
      bottomInset: insets.bottom,
      cardHeight,
      docked: take.docked,
    });
  const card = cardRect(props.attentionHeight);
  const botsCard = cardRect(props.botsHeight);
  const workspacesCard = cardRect(props.workspacesHeight);
  const shown = props.visible && props.activity !== "swiping";
  const tucked = props.activity === "scrolling" ? take.scrollTuck : 0;

  const presence = useSharedValue(shown ? 1 : 0);
  const tuck = useSharedValue(0);
  const press = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- slides the bubble in, out and into its scroll tuck
  useEffect(() => {
    presence.set(
      shown && !reduceMotion ? withSpring(1, REST_SPRING) : withTiming(shown ? 1 : 0, FADE),
    );
    tuck.set(withTiming(tucked, { duration: tucked > 0 ? 160 : 320, easing: FADE.easing }));
  }, [presence, reduceMotion, shown, tuck, tucked]);

  const { overhang, visibleWidth: reach, height, radius } = rest;
  const dragSpan = windowWidth - card.x;
  const cardStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: reduceMotion ? 0 : edgeCardOffset(dragSpan, progress.get()) }],
    opacity: reduceMotion ? progress.get() : 1,
  }));
  // Apart from `cardStyle`, so a pull that keeps its target never lays the card out again.
  const cardFrameStyle = useAnimatedStyle(() => ({
    top: interpolate(
      page.get(),
      [-1, 0, 1],
      [botsCard.y, card.y, workspacesCard.y],
      Extrapolation.CLAMP,
    ),
    height: interpolate(
      page.get(),
      [-1, 0, 1],
      [botsCard.height, card.height, workspacesCard.height],
      Extrapolation.CLAMP,
    ),
  }));
  const shape = useDerivedValue(() => {
    const visible =
      reach * (1 - tuck.get()) * presence.get() -
      HIDDEN_OFFSET * (1 - presence.get()) -
      press.get() * 3;
    const centerY = resolveEdgeCenterY({
      windowHeight,
      topInset: insets.top,
      keyboardHeight: -keyboardOffset.get(),
    });
    return { left: windowWidth - visible, centerY, visible };
  });

  const glassStyle = useAnimatedStyle(() => {
    const bubble = shape.get();
    return {
      left: bubble.left + progress.get() * (reach + HIDDEN_OFFSET),
      top: bubble.centerY - height / 2,
      width: Math.max(1, bubble.visible + overhang),
      height,
      borderRadius: radius,
    };
  });
  const poolStyle = useAnimatedStyle(() => {
    const p = Math.max(0, Math.min(1, progress.get()));
    const poolHeight = height + 34;
    return {
      top: shape.get().centerY - poolHeight / 2,
      height: poolHeight,
      transform: [{ translateX: p * 60 + (1 - presence.get()) * 40 }],
    };
  });
  const contentStyle = useAnimatedStyle(() => {
    const s = shape.get();
    return {
      left: s.left,
      top: s.centerY - height / 2,
      // Stay centred in what still shows, so a tucked count isn't cut in half.
      width: Math.max(1, Math.min(reach, s.visible)),
      height: height,
      opacity: interpolate(progress.get(), [0, 0.18], [1, 0], Extrapolation.CLAMP) * presence.get(),
    };
  });
  const { draggable } = take;
  const hitStyle = useAnimatedStyle(() => {
    const s = shape.get();
    const w = Math.max(draggable ? EDGE_DRAG_WIDTH : EDGE_MIN_HIT, s.visible + 6);
    const h = Math.max(draggable ? DRAG_HEIGHT : EDGE_MIN_HIT, height + 8);
    return { left: windowWidth - w, top: s.centerY - h / 2, width: w, height: h };
  });

  // Threads change mid-drag; the responder has to outlive that, or the release never lands.
  const onCardDragEnd = useStableCallback(props.onCardDragEnd);
  const cardResponder = useMemo(
    () =>
      createPanResponder({
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          shouldStartEdgeDrag(true, gesture.dx, gesture.dy),
        onPanResponderMove: (_event, gesture) => {
          progress.set(edgeDragProgress(true, gesture.dx, dragSpan));
        },
        onPanResponderRelease: (_event, gesture) => {
          onCardDragEnd(edgeOpenAfterDrag(true, gesture.dx, gesture.vx));
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderTerminate: () => onCardDragEnd(true),
      }),
    [dragSpan, onCardDragEnd, progress],
  );
  // Hands every step to the worklets `EdgeDragArea` calls, so both pulls choose targets alike.
  const bubbleResponder = useMemo(
    () =>
      createPanResponder({
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          shouldStartEdgeDrag(false, gesture.dx, gesture.dy),
        onPanResponderGrant: (_event, gesture) => runOnUI(begin)(gesture.y0),
        onPanResponderMove: (_event, gesture) => runOnUI(move)(gesture.dx, gesture.dy),
        onPanResponderRelease: (_event, { dx, dy, vx, vy }) =>
          runOnUI(end)({ dx, dy, vx, vy, canceled: false }),
        onPanResponderTerminationRequest: () => false,
        onPanResponderTerminate: () => runOnUI(end)({ dx: 0, dy: 0, vx: 0, vy: 0, canceled: true }),
      }),
    [begin, end, move],
  );

  const glass = (
    <>
      {take.pool && NATIVE_LIQUID_GLASS_SUPPORTED ? (
        <AnimatedGlassSurface
          chrome="none"
          tintColor={null}
          pointerEvents="none"
          style={[
            { position: "absolute", left: windowWidth, width: POOL_WIDTH, borderRadius: 20 },
            poolStyle,
          ]}
        >
          {null}
        </AnimatedGlassSurface>
      ) : null}
      <AnimatedGlassSurface
        chrome="none"
        tintColor={null}
        fallbackClassName="border border-border/70"
        pointerEvents="none"
        style={[{ position: "absolute", borderCurve: "continuous" }, glassStyle]}
      >
        {null}
      </AnimatedGlassSurface>
    </>
  );

  const Content = take.Content;
  return (
    <Reanimated.View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {take.bare ? null : NATIVE_LIQUID_GLASS_SUPPORTED ? (
        <GlassContainer
          spacing={take.pool ? POOL_MERGE_SPACING : 0}
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
        >
          {glass}
        </GlassContainer>
      ) : (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {glass}
        </View>
      )}

      {open ? (
        <Reanimated.View
          accessibilityViewIsModal
          onAccessibilityEscape={() => onCardDragEnd(false)}
          {...cardResponder.panHandlers}
          style={[
            {
              position: "absolute",
              left: card.x,
              width: card.width,
              overflow: "hidden",
              borderRadius: EDGE_CARD_RADIUS,
              borderCurve: "continuous",
            },
            cardFrameStyle,
            cardStyle,
          ]}
        >
          <GlassSurface
            chrome="none"
            tintColor={null}
            fallbackClassName="border border-border/70"
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { borderRadius: EDGE_CARD_RADIUS, borderCurve: "continuous" },
            ]}
          >
            {null}
          </GlassSurface>
          {props.children}
        </Reanimated.View>
      ) : null}

      {/* The button below carries the label. */}
      <Reanimated.View
        pointerEvents="none"
        accessibilityElementsHidden
        style={[{ position: "absolute" }, contentStyle]}
      >
        <Content ticks={props.ticks} />
      </Reanimated.View>

      {/* Stays mounted through a drag, which it owns, after the card has opened. */}
      <Reanimated.View
        pointerEvents={shown && !open ? "box-none" : "none"}
        accessibilityElementsHidden={open || !shown}
        style={[{ position: "absolute" }, hitStyle]}
        {...(draggable ? bubbleResponder.panHandlers : undefined)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.accessibilityLabel}
          accessibilityHint={props.accessibilityHint}
          accessibilityActions={props.accessibilityActions}
          onAccessibilityAction={(event) =>
            props.onAccessibilityAction(event.nativeEvent.actionName)
          }
          disabled={open || !shown}
          style={StyleSheet.absoluteFill}
          onPressIn={() => press.set(withTiming(1, { duration: 90 }))}
          onPressOut={() => press.set(withSpring(0, REST_SPRING))}
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            props.onOpen();
          }}
        />
      </Reanimated.View>

      {open ? <EdgeTargetGuide pull={props.pull} target={props.target} bots={props.bots} /> : null}
    </Reanimated.View>
  );
}
