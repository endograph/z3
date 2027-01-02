/**
 * The bots area over a thread list: a drag stretches it on the UI thread and the list under it
 * moves along, without a render of either. `PinnedBotsBar` draws the area and owns the drag; the
 * parts here are what the list needs. The rules are in `client-runtime/state/bots-area`.
 */
import { useAtomValue } from "@effect/atom-react";
import { botsAreaListOffset } from "@t3tools/client-runtime/state/bots-area";
import * as Atom from "effect/reactivity/Atom";
import {
  createContext,
  use,
  useCallback,
  useMemo,
  useState,
  type ComponentPropsWithRef,
} from "react";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import {
  Platform,
  ScrollView,
  View,
  type ScrollViewProps,
  type ScrollViewInstance,
} from "react-native";
import Reanimated, {
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  useSharedValue,
} from "react-native-reanimated";

export interface BotsArea {
  /** How far the area reaches below its closed height. */
  readonly stretch: SharedValue<number>;
  readonly listOffset: SharedValue<number>;
  /**
   * The scroll room the list needs for the stretched area. It is set from the start of a pull
   * until the area has closed, and 0 otherwise.
   */
  readonly listInset: Atom.Writable<number>;
}

export const BotsAreaContext = createContext<(BotsArea & { readonly closedHeight: number }) | null>(
  null,
);

export function useBotsArea(): BotsArea {
  const stretch = useSharedValue(0);
  // Until the list reports a scroll it rests at its top, wherever its insets put that.
  const listOffset = useSharedValue(Number.NEGATIVE_INFINITY);
  const [listInset] = useState(() => Atom.make(0));
  return useMemo(() => ({ stretch, listOffset, listInset }), [stretch, listOffset, listInset]);
}

/** A thread list's scroll view, which keeps its first thread right below the bots area. */
export function BotsAreaScrollView({ ref, ...props }: ComponentPropsWithRef<typeof ScrollView>) {
  const area = use(BotsAreaContext);
  if (area === null) throw new Error("The list is outside a BotsAreaContext.");
  const { stretch, listOffset } = area;
  // LegendList follows a new `contentInset` itself. On Android the spacer holds the closed height.
  const restInset = props.contentInset?.top ?? 0;
  const spacerHeight = Platform.OS === "ios" ? 0 : area.closedHeight;
  const animatedRef = useAnimatedRef<ScrollViewInstance>();
  useScrollOffset(animatedRef, listOffset);
  const listInset = useAtomValue(area.listInset);
  const setRef = useCallback(
    (node: ScrollViewInstance | null) => {
      if (node) animatedRef(node);
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [animatedRef, ref],
  );
  useAnimatedReaction(
    () => spacerHeight + stretch.get(),
    (shift, previousShift) => {
      if (previousShift === null || shift === previousShift) return;
      const offset = listOffset.get();
      const next =
        Platform.OS === "ios"
          ? botsAreaListOffset({ offset, inset: restInset, previousShift, shift })
          : // BotsAreaListSpacer moves the content; only a scrolled list has to be held in place.
            offset <= 1
            ? offset
            : Math.max(0, offset + shift - previousShift);
      if (next === offset) return;
      listOffset.set(next);
      scrollTo(animatedRef, 0, next, false);
    },
  );
  return (
    <ScrollView
      {...props}
      ref={setRef}
      {...(Platform.OS === "ios"
        ? {
            contentInset: { ...props.contentInset, top: restInset + listInset },
            // The first frames of a pull scroll past the inset, which React sets a moment later.
            scrollToOverflowEnabled: true,
          }
        : {})}
    />
  );
}

/** Android has no content inset, so the list makes room above its first row instead. */
export function BotsAreaListSpacer() {
  const area = use(BotsAreaContext);
  if (area === null) throw new Error("The list is outside a BotsAreaContext.");
  const { stretch, closedHeight } = area;
  const style = useAnimatedStyle(() => ({ height: closedHeight + stretch.get() }));
  return <Reanimated.View style={style} />;
}

export function BotsAreaPane({
  area,
  height,
  ...props
}: ComponentPropsWithRef<typeof View> & {
  readonly area: BotsArea;
  readonly height: number;
}) {
  return (
    <BotsAreaContext value={{ ...area, closedHeight: height }}>
      <View {...props} />
    </BotsAreaContext>
  );
}
function SidebarScrollView(props: ScrollViewProps) {
  const scrollView = <BotsAreaScrollView {...props} />;
  return Platform.OS === "ios" ? (
    <NativeScrollViewMarker style={{ flex: 1 }}>{scrollView}</NativeScrollViewMarker>
  ) : (
    scrollView
  );
}

export function renderSidebarScrollView(props: ScrollViewProps) {
  return <SidebarScrollView {...props} />;
}
