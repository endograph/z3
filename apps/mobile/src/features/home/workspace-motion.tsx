import {
  adjacentWorkspace,
  pageWorkspace,
  workspaceIndex,
  type ThreadListFilters,
} from "@t3tools/client-runtime/state/thread-workspaces";
import { createContext, useContext, useState, type PropsWithChildren } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

type Slide = { from: number; next: ThreadListFilters; direction: number; offset: Animated.Value };
export const Preview = createContext<ThreadListFilters | null>(null);
function createMotion(publish: (slide: Slide | null) => void) {
  let slide: Slide | null = null;
  let width = 1;
  let settling = false;
  function move(list: ThreadListFilters, dx: number) {
    if (settling || !list.saved?.length) return;
    const direction = Math.sign(dx) || 1;
    if (slide?.direction !== direction) {
      slide = {
        direction,
        from: workspaceIndex(list),
        next: adjacentWorkspace(list, direction),
        offset: new Animated.Value(0),
      };
      publish(slide);
    }
    slide.offset.setValue(direction * Math.min(Math.abs(dx) / width, 1));
  }
  function finish(
    list: ThreadListFilters,
    dx: number,
    dy: number,
    save: (next: ThreadListFilters) => Promise<unknown>,
  ) {
    if (settling || !slide) return;
    const current = slide;
    const commit =
      pageWorkspace(list, dx, dy) !== list &&
      Math.sign(dx) === current.direction &&
      workspaceIndex(list) === current.from;
    settling = true;
    Animated.timing(current.offset, {
      toValue: commit ? current.direction : 0,
      duration: commit ? 190 : 145,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start(({ finished }) => {
      function clear() {
        slide = null;
        settling = false;
        publish(null);
      }
      if (commit && finished) void save(current.next).finally(clear);
      else clear();
    });
  }
  return {
    move,
    finish,
    resize: (w: number) => {
      width = Math.max(1, w);
    },
  };
}
const Motion = createContext<ReturnType<typeof createMotion> | null>(null);
const CurrentSlide = createContext<Slide | null>(null);
export function MotionProvider({ children }: PropsWithChildren) {
  const [slide, setSlide] = useState<Slide | null>(null);
  const [motion] = useState(() => createMotion(setSlide));
  return (
    <Motion value={motion}>
      <CurrentSlide value={slide}>{children}</CurrentSlide>
    </Motion>
  );
}
export function useMotion() {
  return useContext(Motion);
}
const PageOffset = createContext<Animated.AnimatedInterpolation<number> | number>(0);
export function FixedBotsBar({ children }: PropsWithChildren) {
  const preview = useContext(Preview);
  const offset = useContext(PageOffset);
  if (preview) return null;
  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        {
          transform: [
            { translateX: typeof offset === "number" ? 0 : Animated.multiply(offset, -1) },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}
export function WorkspacePages({
  children,
  index,
  title = false,
}: PropsWithChildren<{ index: number; title?: boolean }>) {
  const motion = useMotion();
  const slide = useContext(CurrentSlide);
  const [width, setWidth] = useState(0);
  const active = slide?.from === index ? slide : null;
  function page(preview: boolean) {
    const start = preview && active ? -active.direction * width : 0;
    const translateX = active
      ? active.offset.interpolate({ inputRange: [0, 1], outputRange: [start, start + width] })
      : 0;
    return (
      <Animated.View
        key={preview && active ? workspaceIndex(active.next) : index}
        style={[StyleSheet.absoluteFill, { zIndex: preview ? 0 : 1, transform: [{ translateX }] }]}
        pointerEvents={preview ? "none" : "auto"}
        accessibilityElementsHidden={preview}
        importantForAccessibility={preview ? "no-hide-descendants" : "auto"}
      >
        <Preview value={preview && active ? active.next : null}>
          <PageOffset value={translateX}>{children}</PageOffset>
        </Preview>
      </Animated.View>
    );
  }
  return (
    <View
      style={{ flex: 1, overflow: "hidden" }}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        setWidth(w);
        if (!title) motion?.resize(w);
      }}
    >
      {page(false)}
      {active ? page(true) : null}
    </View>
  );
}
