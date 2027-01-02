import { type AttentionBranch, resolveTideStatus } from "@t3tools/client-runtime/state/bots";
import { threadFamilies } from "../../state/threads";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { isBotThread } from "@t3tools/contracts/botThreads";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import {
  resolveThreadListProviderStack,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
  workingDurationShownMs,
  type EnvironmentProject,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { botsToggleWidth, layoutBotRow } from "@t3tools/client-runtime/state/bots";
import {
  botsAreaExtent,
  botsAreaOpensOnRelease,
  botsAreaStretch,
} from "@t3tools/client-runtime/state/bots-area";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  providerInstanceNameLabel,
  resolveThreadProviderInstance,
} from "@t3tools/client-runtime/state/thread-provider-instance";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { BlurView } from "expo-blur";
import { part, plural, useGT, useMessages } from "gt-react-native";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  GestureDetector,
  type PanGestureConfig,
  usePanGesture,
} from "react-native-gesture-handler";
import Reanimated, {
  cancelAnimation,
  runOnJS,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnUI } from "react-native-worklets";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { useAppActive } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  extractInstantThreadPreview,
  type ThreadStatusSummaryEntry,
} from "../../state/threadStatusSummary";
import { botsEnabledAtom } from "../../state/botsAndTide";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadFace } from "./ThreadFace";
import { BOT_DOT_CLASS_NAME, BOT_ROW_DOT_STYLE } from "./botStatusDot";
import { resolveBotStatusDot } from "./botThreads";
import type { BotsArea } from "./botsArea";
import {
  BAR_FACE_GAP,
  BOTS_AREA_FOOT,
  BOTS_AREA_LEFT_PADDING,
  BOTS_AREA_RIGHT_PADDING,
  BOTS_TOGGLE_GAP,
  computeBotsAreaClosedHeight,
  computeBotsAreaRowsTop,
  computeHeaderRowAvatarOffsetY,
  computePinnedBotsBarHeight,
  computeStatusRailCurtainMetrics,
  HEADER_FROST_FEATHER,
  MODAL_ROW_MIN_HEIGHT,
} from "./statusRailMorph";
import {
  botRowHeight,
  threadRowItemNode,
  useThreadRowMetrics,
  type ThreadRowItemContent,
} from "./thread-list-items";
import { useBotMenu } from "./use-bot-menu";

export { computePinnedBotsBarHeight, computeStatusRailCurtainMetrics };

export const CURTAIN_SPRING = {
  damping: 24,
  stiffness: 290,
  mass: 0.85,
} as const;

interface ModalStatusPill {
  readonly label: string;
  readonly badgeClassName: string;
  readonly textClassName: string;
}

function resolveModalStatusPill(
  thread: EnvironmentThreadShell,
  wasLatchedRunning: boolean,
  gt: ReturnType<typeof useGT>,
): ModalStatusPill | null {
  const status = resolveTideStatus(thread);
  if (status === "input" || status === "action") {
    return {
      label: status === "input" ? gt`Question` : gt`Needs you`,
      badgeClassName: "border-adaptive-violet-600-400/25 bg-adaptive-violet-600-400/12",
      textClassName: "text-adaptive-violet-600-400",
    };
  }
  if (status === "approval") {
    return {
      label: gt`Approval`,
      badgeClassName: "border-warning-foreground/25 bg-warning",
      textClassName: "text-warning-foreground",
    };
  }
  if (status === "request") {
    return {
      label: gt`Request`,
      badgeClassName: "border-warning-foreground/25 bg-warning",
      textClassName: "text-warning-foreground",
    };
  }
  if (status === "limited") {
    return {
      label: gt`Limited`,
      badgeClassName: "border-warning-foreground/25 bg-warning",
      textClassName: "text-warning-foreground",
    };
  }
  if (status === "failed") {
    return {
      label: gt`Failed`,
      badgeClassName: "border-danger-foreground/25 bg-danger",
      textClassName: "text-danger-foreground",
    };
  }
  if (status === "preparing") {
    return {
      label: gt`Setting up`,
      badgeClassName: "border-adaptive-sky-600-400/25 bg-adaptive-sky-600-400/12",
      textClassName: "text-adaptive-sky-600-400",
    };
  }
  if (status === "working") {
    return {
      label: gt`Working`,
      badgeClassName: "border-adaptive-sky-600-400/25 bg-adaptive-sky-600-400/12",
      textClassName: "text-adaptive-sky-600-400",
    };
  }
  if (status === "waiting") {
    return {
      label: gt`Waiting`,
      badgeClassName: "border-foreground/12 bg-foreground/8",
      textClassName: "text-foreground-muted",
    };
  }
  if (resolveBotStatusDot(thread) === "unread") {
    return {
      label: gt`Unread`,
      badgeClassName: "border-adaptive-emerald-600-400/25 bg-adaptive-emerald-600-400/12",
      textClassName: "text-adaptive-emerald-600-400",
    };
  }
  if (wasLatchedRunning) {
    return {
      label: gt`Done`,
      badgeClassName: "border-adaptive-emerald-600-400/25 bg-adaptive-emerald-600-400/12",
      textClassName: "text-adaptive-emerald-600-400",
    };
  }
  return null;
}

/**
 * The closed area's size for its pane, which lists need for their top inset: the faces and
 * `activeRowsHeight` of rows. Put `onLayout` on the pane.
 */
export function usePinnedBotsBarLayout(botCount: number, activeRowsHeight: number) {
  const { fontScale, width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [paneWidth, setPaneWidth] = useState(windowWidth);
  const [paneHeight, setPaneHeight] = useState(windowHeight);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setPaneWidth(event.nativeEvent.layout.width);
    setPaneHeight(event.nativeEvent.layout.height);
  }, []);
  const faceSize = Math.round(30 * Math.min(Math.max(fontScale, 1), 1.25));
  return {
    paneHeight,
    faceSize,
    ...layoutBotRow(botCount, {
      width: paneWidth - BOTS_AREA_LEFT_PADDING - BOTS_AREA_RIGHT_PADDING,
      faceSize,
      gap: BAR_FACE_GAP,
      toggleGap: BOTS_TOGGLE_GAP,
    }),
    closedHeight: botCount > 0 ? computeBotsAreaClosedHeight(faceSize, activeRowsHeight) : 0,
    onLayout,
  };
}

/** The tint over the blur. Android has no blur here, so its surface is opaque. */
const FROST_OPACITY = Platform.OS === "ios" ? 0.4 : 1;
const EDGE_STOPS = [
  [0, FROST_OPACITY],
  [BOTS_AREA_FOOT / (BOTS_AREA_FOOT + HEADER_FROST_FEATHER), Platform.OS === "ios" ? 0.3 : 0.7],
  [1, 0],
] as const;
/** What to lay over the area's own tint so that the two add up to `opacity`. */
const overFrost = (opacity: number) => 1 - (1 - opacity) / (1 - FROST_OPACITY);
const TITLE_STOPS = [
  [0, overFrost(0.92)],
  [0.8, overFrost(0.84)],
  [1, 0],
] as const;

function useFrostColor(pane: "screen" | "sidebar"): string {
  const { themeVariables } = useAppearancePreferences();
  return String(themeVariables[pane === "sidebar" ? "--color-drawer" : "--color-screen"]);
}

function FrostGradient(props: {
  readonly height: number;
  readonly color: string;
  readonly stops: ReadonlyArray<readonly [offset: number, opacity: number]>;
}) {
  const gradientId = useId();
  return (
    <Svg width="100%" height={props.height}>
      <Defs>
        <LinearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
          {props.stops.map(([offset, opacity]) => (
            <Stop key={offset} offset={offset} stopColor={props.color} stopOpacity={opacity} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
    </Svg>
  );
}

/** The bots area's frosted glass: one clear tint down to its foot, then a soft fade into the list. */
const BotsAreaFrost = memo(function BotsAreaFrost(props: {
  /** Without the fade below the area's edge. */
  readonly height: number;
  readonly pane: "screen" | "sidebar";
}) {
  const color = useFrostColor(props.pane);
  const isDarkMode = useAppearancePreferences().themeAppearance === "dark";
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute inset-x-0 top-0"
    >
      {Platform.OS === "ios" ? (
        <BlurView
          pointerEvents="none"
          intensity={42}
          tint={isDarkMode ? "dark" : "light"}
          style={{ position: "absolute", top: 0, left: 0, right: 0, height: props.height - 2 }}
        />
      ) : null}
      <View
        style={{
          height: props.height - BOTS_AREA_FOOT,
          backgroundColor: color,
          opacity: FROST_OPACITY,
        }}
      />
      <FrostGradient
        height={BOTS_AREA_FOOT + HEADER_FROST_FEATHER}
        color={color}
        stops={EDGE_STOPS}
      />
    </View>
  );
});

/** Keeps the title row denser than the area, whose surface slides behind it. */
const TitleFrost = memo(function TitleFrost(props: {
  readonly height: number;
  readonly pane: "screen" | "sidebar";
}) {
  const color = useFrostColor(props.pane);
  return (
    <View pointerEvents="none" className="absolute inset-x-0 top-0">
      <FrostGradient height={props.height} color={color} stops={TITLE_STOPS} />
    </View>
  );
});

const subscribeNever = () => () => undefined;

/** 1-second duration clock safe both inside screens and root-level FullWindowOverlay modals. */
function useActiveSecondClock(enabled: boolean, select: (nowMs: number) => number): number {
  const appActive = useAppActive();
  const ticking = enabled && appActive;
  const readSnapshot = () => select(secondTick.getSnapshot());
  return useSyncExternalStore(
    ticking ? secondTick.subscribe : subscribeNever,
    readSnapshot,
    readSnapshot,
  );
}

interface StatusModalThreadRowProps {
  readonly branch?: AttentionBranch | undefined;
  readonly onToggleBranch?: (() => void) | undefined;
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly selected: boolean;
  readonly canOperate: boolean;
  readonly autoSettleOptOutSupported: boolean;
  readonly showDivider: boolean;
  readonly activeClock: boolean;
  readonly hideAvatar: boolean;
  readonly showBotPill: boolean;
  readonly wasLatchedRunning: boolean;
  readonly summaryEntry: ThreadStatusSummaryEntry | null;
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
  readonly onSetAutoSettle?:
    | ((thread: EnvironmentThreadShell, enabled: boolean) => void)
    | undefined;
}

/** The machine and provider, drawn by the thread list's own row items. */
function StatusModalThreadMetadata({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const m = useMessages();
  const metrics = useThreadRowMetrics();
  const environmentLabels = useSavedEnvironmentLabels();
  const { providersByEnvironmentId, machineByEnvironmentId } = useAtomValue(
    threadListEnvironmentsAtom,
  );
  const providers = providersByEnvironmentId.get(thread.environmentId);
  const instance = resolveThreadProviderInstance(providers, thread);
  const providerStack = resolveThreadListProviderStack(thread, providers);
  const iconUrl = providerStack.at(-1)?.iconUrl;
  const content: ThreadRowItemContent = {
    environmentId: thread.environmentId,
    title: thread.title,
    titleClassName: "",
    project: null,
    projectDisplayName: null,
    branch: null,
    issues: undefined,
    pr: null,
    environmentLabel:
      environmentLabels.size > 1 ? (environmentLabels.get(thread.environmentId) ?? null) : null,
    environmentMachine: machineByEnvironmentId.get(thread.environmentId),
    agents: instance
      ? {
          instance,
          iconUrl,
          nameLabel: providerInstanceNameLabel({
            provider: instance.driverKind,
            iconUrl,
            displayName: instance.displayName,
            showBadge: instance.showBadge,
          }),
          earlier: providerStack.slice(0, -1),
        }
      : null,
    subagents: 0,
    timeLabel: "",
    metrics,
    tone: {
      text: "text-foreground-muted",
      icon: "accent-foreground-muted",
      mutedIcon: "accent-foreground-muted",
      time: "text-foreground-muted",
      providerSurfaceColor: undefined,
    },
  };
  return (
    <View className="min-h-4 flex-row items-center justify-between gap-2">
      <View className="min-w-0 shrink">
        {threadRowItemNode({ id: "environment", form: null, key: "environment" }, content, m)}
      </View>
      {threadRowItemNode({ id: "agents", form: null, key: "agents" }, content, m)}
    </View>
  );
}

/** Shared 3-row status card for Attention & Bots modals (safe inside FullWindowOverlay). */
const StatusModalThreadRow = memo(function StatusModalThreadRow(props: StatusModalThreadRowProps) {
  const gt = useGT();
  const resolve = useMessages();
  const { thread, project, wasLatchedRunning } = props;
  // A captain's row shows its status line, which the shell has.
  const summaryEntry = thread.captain ? null : props.summaryEntry;
  const title = thread.title.trim() || gt`Untitled`;
  const isBot = useAtomValue(botsEnabledAtom) && isBotThread(thread.source.tags);
  const working = isThreadWorking(thread);
  const dot = resolveBotStatusDot(thread);
  const waiting = dot === "waiting";
  const isUnread = !working && threadHasUnseenCompletion(thread);
  const statusPill = resolveModalStatusPill(thread, wasLatchedRunning, gt);
  const subagentCount = props.branch?.count ?? thread.runningSubagentCount ?? 0;

  const startedAt = working ? resolveThreadWorkingStartedAt(thread) : null;
  const startedAtMs = startedAt !== null ? Date.parse(startedAt) : Number.NaN;
  const clockActive = working && props.activeClock && Number.isFinite(startedAtMs);
  const shownMs = useActiveSecondClock(clockActive, (nowMs) =>
    clockActive
      ? workingDurationShownMs(toServerClock(thread.environmentId, nowMs) - startedAtMs)
      : 0,
  );
  const durationLabel = clockActive ? formatWorkingDurationLabel(shownMs, resolve) : "";
  const timeText = !working
    ? formatCompactRelativeTime(resolveThreadActivityTimestamp(thread) ?? thread.createdAt, resolve)
    : "";

  const replyText = working ? null : (summaryEntry?.finalResponseSummary ?? null);
  const recentText = summaryEntry?.recentSummary ?? extractInstantThreadPreview(thread);
  const summaryText =
    replyText ??
    recentText ??
    (summaryEntry?.loading === true ? gt`Summarizing…` : gt`No recent activity`);

  const botMenu = useBotMenu(
    thread,
    props.canOperate,
    props.autoSettleOptOutSupported && props.onSetAutoSettle
      ? () => props.onSetAutoSettle?.(thread, false)
      : undefined,
  );

  const rowContent = (
    <View
      className={cn(
        "flex-row items-start gap-3 px-4 py-2.5",
        props.selected && "bg-foreground/10",
        props.showDivider && "border-b border-foreground/10",
      )}
      style={{ minHeight: MODAL_ROW_MIN_HEIGHT }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open ${{ title }}`}
        onPress={() => props.onSelect(thread)}
        className="absolute inset-0 active:bg-foreground/5"
      />
      <View
        pointerEvents="none"
        className="relative mt-0.5 items-center justify-center"
        style={{ width: 32, height: 32, opacity: props.hideAvatar ? 0 : 1 }}
      >
        <ThreadFace thread={thread} project={project} size={30} />
        {dot ? (
          <View
            className={cn(
              "absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-[1.5px] border-screen",
              BOT_DOT_CLASS_NAME[dot],
            )}
          />
        ) : null}
      </View>

      <View pointerEvents="box-none" className="min-w-0 flex-1 gap-1">
        {/* Header line: Title (+ Bot pill) | Subagents · Status pill · Duration/Time */}
        <View pointerEvents="box-none" className="flex-row items-center justify-between gap-2">
          <View pointerEvents="box-none" className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <Text
              pointerEvents="none"
              numberOfLines={1}
              className={cn(
                "min-w-0 shrink font-t3-semibold text-[14px]",
                dot !== null || props.showBotPill || wasLatchedRunning
                  ? "text-foreground"
                  : "text-foreground-secondary",
              )}
            >
              {title}
            </Text>
            {props.showBotPill && isBot ? (
              <View
                pointerEvents="box-none"
                className="shrink-0 rounded bg-foreground/10 px-1.5 py-0.5"
              >
                <Text
                  pointerEvents="none"
                  className="font-t3-medium text-[10px] text-foreground-muted"
                >{gt`Bot`}</Text>
              </View>
            ) : null}
          </View>

          <View pointerEvents="box-none" className="shrink-0 flex-row items-center gap-1.5">
            {subagentCount > 0 ? (
              <Pressable
                disabled={!props.branch}
                pointerEvents={props.branch ? "auto" : "none"}
                accessibilityRole={props.branch ? "button" : undefined}
                accessibilityState={props.branch ? { expanded: props.branch.expanded } : undefined}
                style={
                  props.branch
                    ? {
                        minWidth: 44,
                        height: 44,
                        marginTop: -8,
                        marginBottom: -18,
                        paddingBottom: 10,
                        justifyContent: "center",
                      }
                    : undefined
                }
                onPress={props.onToggleBranch}
                accessibilityLabel={gt`${plural(
                  { count: subagentCount },
                  {
                    one: part`${{ count: subagentCount }} subagent`,
                    other: part`${{ count: subagentCount }} subagents`,
                  },
                )}`}
              >
                <View className="flex-row items-center justify-center gap-0.5 rounded-full border border-foreground/12 bg-foreground/8 px-1.5 py-0.5">
                  <SymbolView
                    name="robot"
                    size={10}
                    tintColorClassName="accent-foreground-secondary"
                    type="monochrome"
                  />
                  <Text
                    pointerEvents="none"
                    className="font-t3-medium text-[10px] tabular-nums text-foreground-secondary"
                  >
                    {subagentCount}
                  </Text>
                  {props.branch ? (
                    <SymbolView
                      name={props.branch.expanded ? "chevron.down" : "chevron.right"}
                      size={10}
                      tintColorClassName="accent-foreground-secondary"
                      type="monochrome"
                    />
                  ) : null}
                </View>
              </Pressable>
            ) : null}
            {statusPill ? (
              <View
                pointerEvents="box-none"
                className={cn("rounded-full border px-1.5 py-0.5", statusPill.badgeClassName)}
              >
                <Text
                  pointerEvents="none"
                  className={cn("font-t3-semibold text-[10px]", statusPill.textClassName)}
                >
                  {statusPill.label}
                </Text>
              </View>
            ) : null}
            {working && durationLabel.length > 0 ? (
              <Text
                pointerEvents="none"
                className={cn(
                  "font-t3-medium text-xs tabular-nums",
                  waiting ? "text-foreground-muted" : "text-adaptive-sky-600-400",
                )}
              >
                {durationLabel}
              </Text>
            ) : !working && timeText.length > 0 ? (
              <Text pointerEvents="none" className="text-xs tabular-nums text-foreground-muted">
                {timeText}
              </Text>
            ) : null}
          </View>
        </View>

        <Text
          pointerEvents="none"
          numberOfLines={1}
          className={cn(
            "text-[13px] leading-[17px]",
            replyText !== null || summaryEntry?.recentSummary
              ? "text-foreground/85"
              : "text-foreground-muted",
          )}
        >
          {replyText !== null ? (
            <Text
              pointerEvents="none"
              className={cn(
                "font-t3-semibold text-[13px]",
                isUnread || wasLatchedRunning
                  ? "text-adaptive-emerald-600-400"
                  : "text-foreground-muted",
              )}
            >
              {"↳ "}
            </Text>
          ) : null}
          {summaryText}
        </Text>

        <View pointerEvents="none">
          <StatusModalThreadMetadata thread={thread} />
        </View>
      </View>
    </View>
  );

  if (botMenu.actions.length === 0) return rowContent;
  return (
    <Menu
      actions={botMenu.actions}
      shouldOpenOnLongPress
      onPressAction={({ nativeEvent }) => {
        botMenu.handle(nativeEvent.event);
      }}
    >
      {rowContent}
    </Menu>
  );
});

function ExpandedAgents({ thread, empty }: { thread: EnvironmentThreadShell; empty: boolean }) {
  const gt = useGT();
  useAtomMount(threadFamilies.mountAtom(thread.environmentId, thread.id, "attention"));
  const state = threadFamilyRead(
    useAtomValue(threadFamilies.familyAtom(thread.environmentId, thread.id)),
  );
  if (!empty) return null;
  const description = thread.pendingBackgroundTasks.find(
    (task) => task.kind === "subagent",
  )?.description;
  return (
    <Text
      numberOfLines={1}
      style={{ height: 32 }}
      className="ml-5 border-l border-foreground/10 pt-2 pl-3 text-xs text-foreground-muted"
    >
      {description || (state === "pending" ? gt`Loading…` : gt`No recent activity`)}
    </Text>
  );
}

export const RunningCurtainRow = memo(function RunningCurtainRow(props: {
  readonly branch?: AttentionBranch | undefined;
  readonly onToggleBranch: () => void;
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly selected: boolean;
  readonly canOperate: boolean;
  readonly autoSettleOptOutSupported: boolean;
  readonly showDivider: boolean;
  readonly activeClock: boolean;
  readonly wasLatchedRunning?: boolean;
  readonly summaryEntry?: ThreadStatusSummaryEntry | null;
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
  readonly onSetAutoSettle?:
    | ((thread: EnvironmentThreadShell, enabled: boolean) => void)
    | undefined;
}) {
  return (
    <>
      <StatusModalThreadRow
        branch={props.branch}
        onToggleBranch={props.onToggleBranch}
        thread={props.thread}
        project={props.project}
        selected={props.selected}
        canOperate={props.canOperate}
        autoSettleOptOutSupported={props.autoSettleOptOutSupported}
        showDivider={props.showDivider}
        activeClock={props.activeClock}
        hideAvatar={false}
        showBotPill
        wasLatchedRunning={props.wasLatchedRunning ?? false}
        summaryEntry={props.summaryEntry ?? null}
        onSelect={props.onSelect}
        onSetAutoSettle={props.onSetAutoSettle}
      />
      {props.branch?.expanded ? (
        <ExpandedAgents thread={props.thread} empty={props.branch.empty} />
      ) : null}
    </>
  );
});

export const BotCurtainRow = memo(function BotCurtainRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly selected: boolean;
  readonly canOperate: boolean;
  readonly autoSettleOptOutSupported: boolean;
  readonly showDivider: boolean;
  readonly hideAvatar: boolean;
  readonly activeClock?: boolean;
  readonly summaryEntry?: ThreadStatusSummaryEntry | null;
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
  readonly onSetAutoSettle?:
    | ((thread: EnvironmentThreadShell, enabled: boolean) => void)
    | undefined;
}) {
  return (
    <StatusModalThreadRow
      thread={props.thread}
      project={props.project}
      selected={props.selected}
      canOperate={props.canOperate}
      autoSettleOptOutSupported={props.autoSettleOptOutSupported}
      showDivider={props.showDivider}
      activeClock={props.activeClock ?? false}
      hideAvatar={props.hideAvatar}
      showBotPill={false}
      wasLatchedRunning={false}
      summaryEntry={props.summaryEntry ?? null}
      onSelect={props.onSelect}
      onSetAutoSettle={props.onSetAutoSettle}
    />
  );
});

/** Softly blurred & dimmed ambient backdrop behind the floating Liquid Glass modal. */
export const StatusGlassBackdrop = memo(function StatusGlassBackdrop(props: {
  readonly active: boolean;
  readonly opacityStyle: ReturnType<typeof useAnimatedStyle>;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  const { themeAppearance } = useAppearancePreferences();
  const isDarkMode = themeAppearance === "dark";
  return (
    <Reanimated.View
      pointerEvents={props.active ? "auto" : "none"}
      style={[StyleSheet.absoluteFill, props.opacityStyle]}
    >
      {Platform.OS === "ios" ? (
        <BlurView
          pointerEvents="none"
          intensity={22}
          tint={isDarkMode ? "dark" : "light"}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: isDarkMode ? "rgba(0,0,0,0.34)" : "rgba(0,0,0,0.18)" },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel}
        style={StyleSheet.absoluteFill}
        onPress={props.onPress}
      />
    </Reanimated.View>
  );
});

const SETTLE_SPRING = { stiffness: 320, damping: 32, mass: 1 } as const;
/** The finger's travel before a touch on the area counts as a pull and stops being a tap. */
const PULL_SLOP = 4;
/** Surface above the pane, so a pull past the open height never shows its upper end. */
const SURFACE_SLACK = 48;

/** Drags the area's edge. The faces, the rows and the grabber each have one. */
function useBotsAreaPan(input: {
  readonly area: BotsArea;
  readonly extent: number;
  readonly open: SharedValue<boolean>;
  readonly enabled: boolean;
  readonly onPull: () => void;
  readonly onSettle: (open: boolean) => void;
  readonly onClosed: () => void;
}) {
  const { enabled, extent, open, onPull, onSettle, onClosed } = input;
  const { stretch } = input.area;
  const start = useSharedValue({ y: 0, stretch: 0 });
  const caught = useSharedValue(false);
  const pulling = useSharedValue(false);
  // A new config resets the recognizer, and the pull that mounts the rows renders this again.
  const config = useMemo<PanGestureConfig>(() => {
    const follow = (y: number) => {
      "worklet";
      const from = start.get();
      stretch.set(botsAreaStretch(from.stretch + y - from.y, extent));
    };
    return {
      enabled,
      maxPointers: 1,
      activeOffsetY: [-PULL_SLOP, PULL_SLOP],
      failOffsetX: [-12, 12],
      onBegin: (event) => {
        "worklet";
        pulling.set(false);
        const moving = stretch.get() !== (open.get() ? extent : 0);
        caught.set(moving);
        if (moving) cancelAnimation(stretch);
        // The window's coordinates: the grabber moves along with the finger.
        start.set({ y: event.absoluteY, stretch: stretch.get() });
      },
      onActivate: (event) => {
        "worklet";
        pulling.set(true);
        follow(event.absoluteY);
        runOnJS(onPull)();
      },
      onUpdate: (event) => {
        "worklet";
        follow(event.absoluteY);
      },
      onDeactivate: (event) => {
        "worklet";
        const next = botsAreaOpensOnRelease({
          stretch: stretch.get(),
          startStretch: start.get().stretch,
          extent,
          velocity: event.velocityY,
          wasOpen: open.get(),
        });
        open.set(next);
        settleBotsArea(stretch, next ? extent : 0, event.velocityY, onClosed);
        runOnJS(onSettle)(next);
      },
      onFinalize: () => {
        "worklet";
        // A touch that stopped the area but never pulled it lets it finish.
        if (caught.get() && !pulling.get()) {
          settleBotsArea(stretch, open.get() ? extent : 0, 0, onClosed);
        }
      },
    };
  }, [enabled, extent, open, stretch, start, caught, pulling, onPull, onSettle, onClosed]);
  return usePanGesture(config);
}

function settleBotsArea(
  stretch: SharedValue<number>,
  to: number,
  velocity: number,
  onClosed: () => void,
) {
  "worklet";
  stretch.set(
    withSpring(to, { ...SETTLE_SPRING, velocity, overshootClamping: to === 0 }, (finished) => {
      if (finished && to === 0) runOnJS(onClosed)();
    }),
  );
}

interface PinnedBotsBarProps<Row> {
  readonly area: BotsArea;
  readonly bots: ReadonlyArray<EnvironmentThreadShell>;
  /** A row for every bot. The closed area shows the first `activeCount`. */
  readonly rows: ReadonlyArray<Row>;
  readonly activeCount: number;
  /** Draws a row that is `rowHeight` tall. */
  readonly renderRow: (row: Row) => ReactNode;
  readonly rowHeight: number;
  readonly rowsStyle?: StyleProp<ViewStyle>;
  readonly topInset: number;
  /** What the area must stay clear of below: the safe area and the tab bar. */
  readonly bottomInset: number;
  readonly paneHeight: number;
  readonly faceSize: number;
  readonly visibleCount: number;
  readonly overflowCount: number;
  readonly closedHeight: number;
  readonly pane?: "screen" | "sidebar";
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}

export const PinnedBotsBar = memo(function PinnedBotsBar<Row extends { readonly key: string }>(
  props: PinnedBotsBarProps<Row>,
) {
  const gt = useGT();
  const {
    area,
    bots,
    rows,
    activeCount,
    rowHeight,
    topInset,
    faceSize,
    visibleCount,
    overflowCount,
    closedHeight,
    projectByKey,
    onSelectThread,
    pane = "screen",
  } = props;
  const { stretch } = area;
  const avatarTopPad = computeHeaderRowAvatarOffsetY(faceSize);
  const rowsTop = computeBotsAreaRowsTop(faceSize);
  const { extent, rowsScroll } = botsAreaExtent({
    rowCount: rows.length,
    rowHeight,
    chrome: rowsTop + BOTS_AREA_FOOT - closedHeight,
    available: props.paneHeight - topInset - closedHeight - props.bottomInset,
  });
  // With only active bots, the closed area already shows them all.
  const canOpen = extent > 0;

  const [expanded, setExpanded] = useState(false);
  // The other rows exist from the start of a pull until the area has closed.
  const [showsAll, setShowsAll] = useState(false);
  const open = useSharedValue(false);
  const handlePull = useCallback(() => setShowsAll(true), []);
  const handleClosed = useCallback(() => {
    // An open area also closes when the bots only its open state showed are gone.
    open.set(false);
    setExpanded(false);
    setShowsAll(false);
  }, [open]);
  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) setShowsAll(true);
    open.set(next);
    scheduleOnUI(settleBotsArea, stretch, next ? extent : 0, 0, handleClosed);
  };
  const pan = {
    area,
    extent,
    open,
    onPull: handlePull,
    onSettle: setExpanded,
    onClosed: handleClosed,
  };
  const scrollsRows = rowsScroll && expanded;
  const facesPan = useBotsAreaPan({ ...pan, enabled: canOpen });
  const rowsPan = useBotsAreaPan({ ...pan, enabled: canOpen && !scrollsRows });
  const grabberPan = useBotsAreaPan({ ...pan, enabled: canOpen });

  const setListInset = useAtomSet(area.listInset);
  const listInset = showsAll ? extent : 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the list its scroll room without rendering the screen that holds both
  useLayoutEffect(() => {
    setListInset(listInset);
  }, [listInset, setListInset]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an open area grows and shrinks with its bots and its pane
  useEffect(() => {
    if (open.get()) scheduleOnUI(settleBotsArea, stretch, extent, 0, handleClosed);
  }, [extent, handleClosed, open, stretch]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the list outlives the area, which a search hides
  useEffect(
    () => () => {
      stretch.set(0);
      setListInset(0);
    },
    [setListInset, stretch],
  );

  // Rows that were scrolled come back to their top as the area closes, where the active bots are.
  const rowsRef = useAnimatedRef<ScrollViewInstance>();
  const rowsOffset = useScrollOffset(rowsRef);
  useAnimatedReaction(
    () => Math.min(stretch.get(), extent),
    (shown, previous) => {
      if (previous === null || shown >= previous || rowsOffset.get() <= 0) return;
      const offset = (rowsOffset.get() * shown) / previous;
      rowsOffset.set(offset);
      scrollTo(rowsRef, 0, offset, false);
    },
  );

  // The surface keeps its size and slides, and what it holds slides back by as much. Its lower
  // edge follows the finger that way without a layout, or a resized blur, per frame.
  const surfaceStyle = useAnimatedStyle(() => ({ transform: [{ translateY: stretch.get() }] }));
  const contentStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -stretch.get() }] }));
  const hiddenHeight = extent + SURFACE_SLACK;
  const surfaceHeight = hiddenHeight + topInset + closedHeight;
  const rowsHeight = extent + closedHeight - rowsTop - BOTS_AREA_FOOT;

  const hitSlop = { top: 8, bottom: 8, left: BAR_FACE_GAP / 2, right: BAR_FACE_GAP / 2 };
  const dotBorderClass = pane === "sidebar" ? "border-drawer" : "border-screen";
  return (
    <View
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, { zIndex: 30, overflow: "hidden" }]}
    >
      <Reanimated.View
        pointerEvents="box-none"
        style={[
          {
            position: "absolute",
            top: -hiddenHeight,
            left: 0,
            right: 0,
            height: surfaceHeight + HEADER_FROST_FEATHER,
          },
          surfaceStyle,
        ]}
      >
        <BotsAreaFrost height={surfaceHeight} pane={pane} />
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            // The rows end above the grabber, where the surface starts to fade.
            bottom: HEADER_FROST_FEATHER + BOTS_AREA_FOOT,
            overflow: "hidden",
          }}
        >
          <GestureDetector gesture={rowsPan}>
            <Reanimated.View
              collapsable={false}
              style={[
                {
                  position: "absolute",
                  top: hiddenHeight + topInset + rowsTop,
                  left: 0,
                  right: 0,
                  height: rowsHeight,
                },
                contentStyle,
              ]}
            >
              <ScrollView
                ref={rowsRef}
                scrollEnabled={scrollsRows}
                scrollEventThrottle={16}
                alwaysBounceVertical={false}
                scrollsToTop={false}
                contentInsetAdjustmentBehavior="never"
                contentContainerStyle={props.rowsStyle}
                showsVerticalScrollIndicator={scrollsRows}
              >
                {(showsAll ? rows : rows.slice(0, activeCount)).map((row) => (
                  <View key={row.key}>{props.renderRow(row)}</View>
                ))}
              </ScrollView>
            </Reanimated.View>
          </GestureDetector>
        </View>
        <GestureDetector gesture={facesPan}>
          <Reanimated.View
            collapsable={false}
            style={[
              {
                position: "absolute",
                top: hiddenHeight + topInset,
                left: 0,
                right: 0,
                height: activeCount > 0 ? rowsTop : closedHeight,
              },
              contentStyle,
            ]}
          >
            <Pressable
              // Without anything to open, a screen reader goes to the faces inside.
              accessible={canOpen}
              disabled={!canOpen}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityLabel={
                expanded ? gt`Close Bots` : gt`Expand Bots (${{ count: bots.length }})`
              }
              onPress={toggle}
              className="flex-1 justify-between"
              style={{
                paddingLeft: BOTS_AREA_LEFT_PADDING,
                paddingRight: BOTS_AREA_RIGHT_PADDING,
                paddingTop: avatarTopPad,
                paddingBottom: 3,
              }}
            >
              <View className="relative flex-row items-center" style={{ gap: BAR_FACE_GAP }}>
                {bots.slice(0, visibleCount).map((bot) => {
                  const title = bot.title.trim() || gt`Untitled`;
                  const dot = resolveBotStatusDot(bot);
                  const project =
                    projectByKey.get(scopedProjectKey(bot.environmentId, bot.projectId)) ?? null;
                  return (
                    <View
                      key={scopedThreadKey(bot.environmentId, bot.id)}
                      style={{ width: faceSize, height: faceSize }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={[gt`Open ${{ title }}`, bot.captain && gt`Captain`]
                          .filter(Boolean)
                          .join(", ")}
                        hitSlop={hitSlop}
                        onPress={() => onSelectThread(bot)}
                        className="relative items-center justify-center"
                        style={({ pressed }) => ({
                          width: faceSize,
                          height: faceSize,
                          opacity: pressed ? 0.5 : dot !== null ? 1 : 0.86,
                        })}
                      >
                        <ThreadFace thread={bot} project={project} size={faceSize} />
                        {bot.captain ? (
                          <View
                            className={cn(
                              "absolute -top-0.5 -right-0.5 size-3.5 items-center justify-center rounded-full",
                              pane === "sidebar" ? "bg-drawer" : "bg-screen",
                            )}
                          >
                            <SymbolView
                              name="square.stack.3d.up"
                              size={11}
                              tintColorClassName="accent-foreground"
                              type="monochrome"
                            />
                          </View>
                        ) : null}
                        {dot ? (
                          <View
                            className={cn(
                              "absolute rounded-full",
                              dotBorderClass,
                              BOT_DOT_CLASS_NAME[dot],
                            )}
                            style={BOT_ROW_DOT_STYLE}
                          />
                        ) : null}
                      </Pressable>
                    </View>
                  );
                })}
                {canOpen || overflowCount > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      expanded
                        ? gt`Close Bots`
                        : overflowCount > 0
                          ? gt`Show ${{ overflowCount }} more bots`
                          : gt`Expand Bots (${{ count: bots.length }})`
                    }
                    hitSlop={{ top: 10, bottom: 10, left: 4, right: BOTS_AREA_RIGHT_PADDING }}
                    onPress={toggle}
                    disabled={!canOpen}
                    className="absolute right-0 h-[26px] flex-row items-center justify-center gap-0.5 rounded-full bg-foreground/8"
                    style={({ pressed }) => ({
                      width: botsToggleWidth(overflowCount),
                      opacity: pressed ? 0.5 : 1,
                    })}
                  >
                    {overflowCount > 0 && !expanded ? (
                      <Text
                        allowFontScaling={false}
                        className="font-t3-medium text-[13px] tabular-nums text-foreground-secondary"
                      >
                        {`+${overflowCount}`}
                      </Text>
                    ) : null}
                    {canOpen ? (
                      <SymbolView
                        name={expanded ? "chevron.up" : "chevron.down"}
                        size={10}
                        tintColorClassName="accent-foreground-secondary"
                        type="monochrome"
                      />
                    ) : null}
                  </Pressable>
                ) : null}
              </View>
            </Pressable>
          </Reanimated.View>
        </GestureDetector>
        <GestureDetector gesture={grabberPan}>
          <View
            collapsable={false}
            // Below the faces alone it would cover their lower end.
            pointerEvents={canOpen && (showsAll || activeCount > 0) ? "auto" : "none"}
            className="absolute right-0 left-0 items-center justify-end pb-0.5"
            style={{ bottom: HEADER_FROST_FEATHER, height: BOTS_AREA_FOOT }}
          >
            {canOpen ? <View className="h-[3px] w-8 rounded-full bg-foreground/15" /> : null}
          </View>
        </GestureDetector>
      </Reanimated.View>
      {Platform.OS === "ios" ? <TitleFrost height={topInset} pane={pane} /> : null}
    </View>
  );
}) as <Row extends { readonly key: string }>(props: PinnedBotsBarProps<Row>) => ReactNode;

/** The two list surfaces use the same height for the overlay and the scroll inset. */
export function useBotsPane(botCount: number, activeCount: number, searching: boolean) {
  const rowHeight = botRowHeight(useThreadRowMetrics());
  const { onLayout, ...layout } = usePinnedBotsBarLayout(botCount, activeCount * rowHeight);
  const visible = !searching && botCount > 0;
  return {
    onLayout,
    visible,
    height: visible ? layout.closedHeight : 0,
    bar: { ...layout, rowHeight },
  };
}
