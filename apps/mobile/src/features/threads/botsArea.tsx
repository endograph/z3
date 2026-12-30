/**
 * The bots area over a thread list: a drag stretches it on the UI thread and the list under it
 * moves along, without a render of either. `PinnedBotsBar` draws the area and owns the drag; the
 * parts here are what the list needs. The rules are in `client-runtime/state/bots-area`.
 */
import { useAtomValue } from "@effect/atom-react";
import { botsAreaListOffset, botsAreaListShift } from "@t3tools/client-runtime/state/bots-area";
import * as Atom from "effect/reactivity/Atom";
import {
  createContext,
  use,
  useCallback,
  useMemo,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from "react";
import { Platform, ScrollView, type ScrollViewInstance } from "react-native";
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
  /** The height of the list's leading rows for bots that need attention. */
  readonly previewHeight: SharedValue<number>;
  readonly listOffset: SharedValue<number>;
  readonly settled: Atom.Writable<BotsAreaSettled>;
}

/** What changes only when a pull starts or the area comes to rest. */
interface BotsAreaSettled {
  readonly open: boolean;
  /** The scroll room the list needs above its first row while the area is stretched. */
  readonly listInset: number;
}

export const BOTS_AREA_CLOSED: BotsAreaSettled = { open: false, listInset: 0 };

export const BotsAreaContext = createContext<BotsArea | null>(null);

export function useBotsArea(): BotsArea {
  const stretch = useSharedValue(0);
  const previewHeight = useSharedValue(0);
  // Until the list reports a scroll it rests at its top, wherever its insets put that.
  const listOffset = useSharedValue(Number.NEGATIVE_INFINITY);
  const [settled] = useState(() => Atom.make(BOTS_AREA_CLOSED));
  return useMemo(
    () => ({ stretch, previewHeight, listOffset, settled }),
    [stretch, previewHeight, listOffset, settled],
  );
}

/** A thread list's scroll view, which keeps its first thread right below the bots area. */
export function BotsAreaScrollView({
  ref,
  restInset,
  ...props
}: ComponentPropsWithRef<typeof ScrollView> & {
  /** How far above the content a list at its top rests: the bar and the closed area. iOS only. */
  readonly restInset: number;
}) {
  const area = use(BotsAreaContext);
  if (area === null) throw new Error("The list is outside a BotsAreaContext.");
  const { stretch, previewHeight, listOffset } = area;
  const animatedRef = useAnimatedRef<ScrollViewInstance>();
  useScrollOffset(animatedRef, listOffset);
  const listInset = useAtomValue(area.settled, (settled) => settled.listInset);
  const setRef = useCallback(
    (node: ScrollViewInstance | null) => {
      if (node) animatedRef(node);
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [animatedRef, ref],
  );
  useAnimatedReaction(
    () => botsAreaListShift(stretch.get(), previewHeight.get()),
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
            contentInset: {
              ...props.contentInset,
              top: (props.contentInset?.top ?? 0) + listInset,
            },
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
  const { stretch, previewHeight } = area;
  const style = useAnimatedStyle(() => ({
    height: botsAreaListShift(stretch.get(), previewHeight.get()),
  }));
  return <Reanimated.View style={style} />;
}

/** A row the closed area leaves in the list. The open one covers it and shows the bot itself. */
export function BotPreviewRow(props: { readonly children: ReactNode }) {
  const area = use(BotsAreaContext);
  if (area === null) throw new Error("The list is outside a BotsAreaContext.");
  const { stretch, previewHeight } = area;
  const open = useAtomValue(area.settled, (settled) => settled.open);
  const style = useAnimatedStyle(() => ({
    opacity: stretch.get() > 0 && stretch.get() >= previewHeight.get() ? 0 : 1,
  }));
  return (
    <Reanimated.View
      accessibilityElementsHidden={open}
      importantForAccessibility={open ? "no-hide-descendants" : "auto"}
      style={style}
    >
      {props.children}
    </Reanimated.View>
  );
}
