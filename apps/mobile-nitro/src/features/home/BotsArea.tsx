/**
 * The bots row above the thread list. It follows a finger down to show every bot and the list makes
 * room under it; the rules are in `client-runtime/state/bots-area`. Pan events and native setters
 * run on the main thread, so the area moves without a render. Only the list's room row takes one.
 */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  botsAreaExtent,
  botsAreaListShift,
  botsAreaOpensOnRelease,
  botsAreaStretch,
} from "@t3tools/client-runtime/state/bots-area";
import { msg } from "gt-i18n";
import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Platform } from "nitro-ui-core";
import {
  GestureRecognizerState,
  PanGestureRecognizer,
  ScrollView,
  ScrollViewContent,
  useRootContext,
  View,
  type ViewRef,
} from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ChipRow } from "../../ui/MenuChips.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { reducesMotion } from "../../ui/uikit.ts";
import { BotFace } from "./BotFace.tsx";
import { BOT_ROW_HEIGHT } from "./ThreadListRow.tsx";

/** The closed area's height, which the list keeps free above its first row. */
export const BOTS_BAR_HEIGHT = 50;
const FACES_HEIGHT = 40;
/** The open area's lower end, which holds the grabber. */
const FOOT_HEIGHT = 20;
/** Surface above the screen, so a pull past the open height never shows its upper end. */
const SURFACE_SLACK = 48;
const SPRING = { stiffness: 320, damping: 32 } as const;
const SPRING_STEP_SECONDS = 1 / 240;

/** The room the list keeps under the stretched area: the height of its first row. */
export interface BotsAreaRoom {
  readonly get: () => number;
  readonly set: (height: number) => void;
  readonly subscribe: (onChange: () => void) => () => void;
}

export function createBotsAreaRoom(): BotsAreaRoom {
  let height = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => height,
    set: (next) => {
      if (next === height) return;
      height = next;
      for (const listener of listeners) listener();
    },
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
}

/** Moves a list at its top along with the area. A list scrolled further keeps its place itself. */
export function BotsAreaRoomRow({ room }: { readonly room: BotsAreaRoom }) {
  return <View layout={{ height: useSyncExternalStore(room.subscribe, room.get) }} />;
}

/** Where the area is and what moves it. It outlives renders, so a pull never waits for one. */
function createBotsAreaMotion(
  room: BotsAreaRoom,
  root: Parameters<PanGestureRecognizer["translation"]>[0],
  on: {
    readonly pull: () => void;
    readonly settle: (open: boolean) => void;
    readonly closed: () => void;
  },
) {
  let stretch = 0;
  let open = false;
  let pulling = false;
  let frame: number | undefined;
  let limits = { extent: 0, rowsScroll: false, previewHeight: 0 };
  const views: { surface?: ViewRef | null; faces?: ViewRef | null; rows?: ViewRef | null } = {};
  const draw = () => {
    // The surface slides and what it holds slides back, so its lower edge follows the finger.
    views.surface?.setTranslation(0, stretch, 0);
    views.faces?.setTranslation(0, -stretch, 0);
    views.rows?.setTranslation(0, -stretch, 0);
    room.set(botsAreaListShift(stretch, limits.previewHeight));
  };
  const stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  const rest = (target: number) => {
    stretch = target;
    draw();
    if (target === 0) on.closed();
  };
  /** Springs on with the finger's speed, which the native springs can't take over. */
  const settle = (velocity: number) => {
    stop();
    const target = open ? limits.extent : 0;
    if (reducesMotion()) return rest(target);
    let speed = velocity;
    let last = performance.now();
    const step = () => {
      frame = undefined;
      const now = performance.now();
      for (let left = Math.min((now - last) / 1000, 0.064); left > 0; left -= SPRING_STEP_SECONDS) {
        const dt = Math.min(left, SPRING_STEP_SECONDS);
        speed += (SPRING.stiffness * (target - stretch) - SPRING.damping * speed) * dt;
        stretch += speed * dt;
      }
      last = now;
      const arrived = Math.abs(target - stretch) < 0.3 && Math.abs(speed) < 10;
      if (arrived || (target === 0 && stretch <= 0)) return rest(target);
      draw();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  const createPan = (allowed: () => boolean) => {
    const pan = new PanGestureRecognizer();
    pan.maximumNumberOfTouches = 1;
    pan.gestureRecognizerShouldBegin = (gesture) => {
      const { x, y } = gesture.velocity(root);
      return allowed() && Math.abs(y) >= Math.abs(x);
    };
    let start = { y: 0, stretch: 0 };
    pan.onPan = (gesture) => {
      const { y } = gesture.translation(root);
      if (gesture.state === GestureRecognizerState.Began) {
        stop();
        pulling = true;
        start = { y, stretch };
        on.pull();
        return;
      }
      if (gesture.state === GestureRecognizerState.Changed) {
        stretch = botsAreaStretch(start.stretch + y - start.y, limits.extent);
        return draw();
      }
      const ended = gesture.state === GestureRecognizerState.Ended;
      if (!ended && gesture.state !== GestureRecognizerState.Cancelled) return;
      pulling = false;
      const velocity = ended ? gesture.velocity(root).y : 0;
      open = botsAreaOpensOnRelease({
        stretch,
        startStretch: start.stretch,
        extent: limits.extent,
        velocity,
        wasOpen: open,
      });
      on.settle(open);
      settle(velocity);
    };
    return pan;
  };
  const anywhere = () => true;
  return {
    setSurface: (view: ViewRef | null) => void (views.surface = view),
    setFaces: (view: ViewRef | null) => void (views.faces = view),
    /** The rows can appear in the middle of a pull. */
    setRows: (view: ViewRef | null) => {
      views.rows = view;
      draw();
    },
    /** An open area grows and shrinks with its bots and its pane. */
    setLimits: (next: typeof limits) => {
      const resized = next.extent !== limits.extent;
      limits = next;
      draw();
      if (open && resized && !pulling) settle(0);
    },
    facesPan: [createPan(anywhere)],
    rowsPan: [createPan(() => !limits.rowsScroll)],
    grabberPan: [createPan(anywhere)],
    toggle: () => {
      open = !open;
      on.settle(open);
      if (open) on.pull();
      settle(0);
    },
    dispose: () => {
      stop();
      room.set(0);
    },
  };
}

export function BotsArea(props: {
  readonly bots: readonly EnvironmentThreadShell[];
  readonly projects: ReadonlyMap<string, EnvironmentProject>;
  readonly room: BotsAreaRoom;
  /** How many of the bots the list shows while the area is closed. */
  readonly previewCount: number;
  /** Draws a row for every bot, each `BOT_ROW_HEIGHT` tall. */
  readonly renderRows: () => ReactNode;
  readonly paneHeight: number;
  readonly sidebarPane: boolean;
}) {
  const { bots, room } = props;
  const m = useMessages();
  const theme = useTheme();
  const root = useRootContext().view;
  const topInset = useSafeArea(...(Platform.OS === "ios" ? ["top" as const] : [])).top;
  const bottomInset = useBottomInset();
  const { extent, rowsScroll } = botsAreaExtent({
    rowCount: bots.length,
    rowHeight: BOT_ROW_HEIGHT,
    chrome: FACES_HEIGHT + FOOT_HEIGHT - BOTS_BAR_HEIGHT,
    available: props.paneHeight - topInset - BOTS_BAR_HEIGHT - bottomInset,
  });
  const [expanded, setExpanded] = useState(false);
  // The rows exist from the start of a pull until the area has closed.
  const [showsRows, setShowsRows] = useState(false);
  const [motion] = useState(() =>
    createBotsAreaMotion(room, root, {
      pull: () => setShowsRows(true),
      settle: setExpanded,
      closed: () => setShowsRows(false),
    }),
  );
  const previewHeight = props.previewCount * BOT_ROW_HEIGHT;

  useLayoutEffect(() => {
    motion.setLimits({ extent, rowsScroll, previewHeight });
  }, [motion, extent, rowsScroll, previewHeight]);
  // The list outlives the area, which a search hides.
  useEffect(() => motion.dispose, [motion]);

  const hiddenHeight = extent + SURFACE_SLACK;
  const top = hiddenHeight + topInset;
  const background = props.sidebarPane ? theme.drawer : theme.screen;
  return (
    <View
      ref={motion.setSurface}
      layout={{
        position: "absolute",
        top: -hiddenHeight,
        left: 0,
        right: 0,
        height: top + BOTS_BAR_HEIGHT,
      }}
      style={{ background }}
    >
      {showsRows ? (
        <View
          layout={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: FOOT_HEIGHT,
            overflow: "hidden",
          }}
        >
          <View
            ref={motion.setRows}
            gestureRecognizers={motion.rowsPan}
            layout={{
              position: "absolute",
              top: top + FACES_HEIGHT,
              left: 0,
              right: 0,
              height: extent + BOTS_BAR_HEIGHT - FACES_HEIGHT - FOOT_HEIGHT,
            }}
          >
            {rowsScroll ? (
              <ScrollView
                contentInsetAdjustmentBehavior="never"
                isNestedScrollingEnabled
                layout={{ flex: 1 }}
              >
                <ScrollViewContent>{props.renderRows()}</ScrollViewContent>
              </ScrollView>
            ) : (
              props.renderRows()
            )}
          </View>
        </View>
      ) : null}
      <View
        ref={motion.setFaces}
        gestureRecognizers={motion.facesPan}
        layout={{
          position: "absolute",
          top,
          left: 0,
          right: 0,
          height: FACES_HEIGHT,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <View layout={{ flex: 1 }}>
          <ChipRow inset={20}>
            {bots.map((thread) => (
              <Pressable
                key={JSON.stringify([thread.environmentId, thread.id])}
                accessibilityTitle={thread.title}
                onPress={() =>
                  openAppLink({
                    kind: "thread",
                    environmentId: thread.environmentId,
                    threadId: thread.id,
                  })
                }
                layout={{ padding: 3 }}
              >
                <BotFace
                  thread={thread}
                  project={props.projects.get(`${thread.environmentId}:${thread.projectId}`)}
                  size={26}
                  background={background}
                />
              </Pressable>
            ))}
          </ChipRow>
        </View>
        <Pressable
          accessibilityTitle={expanded ? m(msg("Close Bots")) : m(msg("Open Bots"))}
          onPress={motion.toggle}
          layout={{
            width: 48,
            height: FACES_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name={expanded ? "chevron.up" : "chevron.down"} size={14} color={theme.muted} />
        </Pressable>
      </View>
      <View
        gestureRecognizers={motion.grabberPan}
        layout={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: showsRows ? FOOT_HEIGHT : BOTS_BAR_HEIGHT - FACES_HEIGHT,
          alignItems: "center",
          justifyContent: "flex-end",
          paddingBottom: 4,
        }}
      >
        <View
          layout={{ width: 32, height: 3 }}
          style={{ background: theme.inputBorder, cornerRadius: 1.5 }}
        />
      </View>
    </View>
  );
}
