/**
 * foxnet unified frosted header bots row & shared-element Liquid Glass modal:
 * extends the title bar's frosted scroll-edge mist seamlessly through the bots row (no separate
 * pill box below the header), and lifts avatars straight out of the header into a glass modal on pull.
 */
import { type AttentionBranch, resolveTideStatus } from "@t3tools/client-runtime/state/bots";
import { threadFamilies } from "../../state/threads";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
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
import { layoutBotRow } from "@t3tools/client-runtime/state/bots";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  providerInstanceNameLabel,
  resolveThreadProviderInstance,
} from "@t3tools/client-runtime/state/thread-provider-instance";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { BOT_ROW_DOT } from "@t3tools/shared/statusSizing";
import { BlurView } from "expo-blur";
import { part, plural, useGT, useMessages } from "gt-react-native";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { useAppActive } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  extractInstantThreadPreview,
  requestThreadStatusSummaries,
  useThreadStatusSummaries,
  type ThreadStatusSummaryEntry,
} from "../../state/threadStatusSummary";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadFace } from "./ThreadFace";
import { type BotStatusDot, resolveBotStatusDot } from "./botThreads";
import {
  BAR_FACE_GAP,
  BOTS_AREA_LEFT_PADDING,
  BOTS_AREA_RIGHT_PADDING,
  computeBotFlightSlots,
  computeHeaderRowAvatarOffsetY,
  computePinnedBotsBarHeight,
  computeStatusRailCurtainMetrics,
  HEADER_FROST_FEATHER,
  MODAL_HANDLE_HEIGHT,
  MODAL_HEADER_HEIGHT,
  MODAL_ROW_MIN_HEIGHT,
  pinnedBotsBarSlotCapacity,
  STATUS_MODAL_DROP_Y,
  STATUS_MODAL_MARGIN_X,
  STATUS_MODAL_RADIUS,
  type BotFlightSlot,
} from "./statusRailMorph";
import {
  threadRowItemNode,
  useThreadRowMetrics,
  type ThreadRowItemContent,
} from "./thread-list-items";
import { useBotMenu } from "./use-bot-menu";

export {
  computePinnedBotsBarHeight,
  computeStatusRailCurtainMetrics,
  pinnedBotsBarSlotCapacity,
  STATUS_MODAL_DROP_Y,
  STATUS_MODAL_MARGIN_X,
};

export type MorphPhase = "collapsed" | "morphing" | "expanded";

export const CURTAIN_SPRING = {
  damping: 24,
  stiffness: 290,
  mass: 0.85,
} as const;

export function createPanGesture() {
  return Gesture.Pan();
}

export type StatusRailPanGesture = ReturnType<typeof createPanGesture>;

const AnimatedGlassSurface = Reanimated.createAnimatedComponent(GlassSurface);

// React Native draws a border inside the box, so the box holds the dot and its ring.
const BOT_ROW_DOT_STYLE = {
  width: BOT_ROW_DOT.size + BOT_ROW_DOT.ring * 2,
  height: BOT_ROW_DOT.size + BOT_ROW_DOT.ring * 2,
  right: -BOT_ROW_DOT.ring,
  bottom: -BOT_ROW_DOT.ring,
  borderWidth: BOT_ROW_DOT.ring,
} as const;

export const BOT_DOT_CLASS_NAME: Record<BotStatusDot, string> = {
  input: "bg-adaptive-violet-600-400",
  attention: "bg-warning-foreground",
  failed: "bg-danger-foreground",
  unread: "bg-adaptive-emerald-600-400",
  working: "bg-adaptive-sky-600-400",
  delegating: "",
  waiting: "bg-foreground-muted",
};

/** Fills a dot or tick whose thread waits on its own subagents: grey above a slanted hairline, blue below. */
export function DelegatingHalves(props: { readonly status: BotStatusDot }) {
  return props.status === "delegating" ? (
    <View className="absolute inset-0 items-center justify-center">
      <View className="shrink-0 -rotate-45 gap-[0.5px]">
        <View className="h-4 w-8 bg-foreground-muted" />
        <View className="h-4 w-8 bg-adaptive-sky-600-400" />
      </View>
    </View>
  ) : null;
}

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
  if (status === "delegating" || status === "waiting") {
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

/** The bar's size for its pane, which lists need for their top inset. Put `onLayout` on the pane. */
export function usePinnedBotsBarLayout(botCount: number) {
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const [paneWidth, setPaneWidth] = useState(windowWidth);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => setPaneWidth(event.nativeEvent.layout.width),
    [],
  );
  const faceSize = Math.round(30 * Math.min(Math.max(fontScale, 1), 1.25));
  const slotsPerRow = pinnedBotsBarSlotCapacity(paneWidth, faceSize);
  return {
    faceSize,
    slotsPerRow,
    barHeight: botCount > 0 ? computePinnedBotsBarHeight(faceSize) : 0,
    onLayout,
  };
}

/**
 * Full-width frosted header mist spanning from `y = 0` past the title row and the bots row,
 * with a soft feathered gradient fade into the scrollable list below (no hard box or seam).
 */
export const HeaderFrostBackdrop = memo(function HeaderFrostBackdrop(props: {
  readonly topInset: number;
  readonly rowHeight: number;
  readonly pane: "screen" | "sidebar";
}) {
  const gradientId = useId();
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const isDarkMode = themeAppearance === "dark";
  const surfaceColor = String(
    props.pane === "sidebar" ? themeVariables["--color-drawer"] : themeVariables["--color-screen"],
  );
  const totalHeight = props.topInset + props.rowHeight + HEADER_FROST_FEATHER;
  const blurHeight = Math.max(0, props.topInset + props.rowHeight - 2);

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: totalHeight,
      }}
    >
      {Platform.OS === "ios" ? (
        <BlurView
          pointerEvents="none"
          intensity={42}
          tint={isDarkMode ? "dark" : "light"}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: blurHeight,
          }}
        />
      ) : null}
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop
              offset="0%"
              stopColor={surfaceColor}
              stopOpacity={Platform.OS === "ios" ? 0.92 : 1}
            />
            <Stop
              offset="58%"
              stopColor={surfaceColor}
              stopOpacity={Platform.OS === "ios" ? 0.84 : 1}
            />
            <Stop
              offset="80%"
              stopColor={surfaceColor}
              stopOpacity={Platform.OS === "ios" ? 0.76 : 1}
            />
            <Stop
              offset="92%"
              stopColor={surfaceColor}
              stopOpacity={Platform.OS === "ios" ? 0.36 : 0.7}
            />
            <Stop offset="100%" stopColor={surfaceColor} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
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
  const { thread, project, summaryEntry, wasLatchedRunning } = props;
  const title = thread.title.trim() || gt`Untitled`;
  const isBot = isBotThread(thread.source.tags);
  const working = isThreadWorking(thread);
  const dot = resolveBotStatusDot(thread);
  const waiting = dot === "delegating" || dot === "waiting";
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
              "absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 overflow-hidden rounded-full border-[1.5px] border-screen",
              BOT_DOT_CLASS_NAME[dot],
            )}
          >
            <DelegatingHalves status={dot} />
          </View>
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

/** Screen-space shared-element bot avatar flying from its header slot into its glass modal row. */
const FlyingBotAvatar = memo(function FlyingBotAvatar(props: {
  readonly bot: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly faceSize: number;
  readonly slot: BotFlightSlot;
  readonly morphProgress: SharedValue<number>;
}) {
  const { bot, project, faceSize, slot, morphProgress } = props;
  const dot = resolveBotStatusDot(bot);

  const animatedStyle = useAnimatedStyle(() => {
    const p = Math.max(0, Math.min(1, morphProgress.get()));
    const span = Math.max(0.01, 1 - slot.staggerDelay);
    const t = Math.max(0, Math.min(1, (p - slot.staggerDelay) / span));
    const xEase = 1 - (1 - t) * (1 - t) * (1 - t);
    const translateX = slot.fromX + (slot.toX - slot.fromX) * xEase;
    const translateY = slot.fromY + (slot.toY - slot.fromY) * t;
    const startScale = slot.isOverflow ? 0.55 : 1;
    const scale = startScale + (slot.toScale - startScale) * t;
    const opacity = slot.isOverflow ? interpolate(t, [0, 0.45], [0, 1], Extrapolation.CLAMP) : 1;
    return {
      opacity,
      transform: [{ translateX }, { translateY }, { scale }],
    };
  });

  return (
    <Reanimated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          top: 0,
          left: 0,
          width: faceSize,
          height: faceSize,
          alignItems: "center",
          justifyContent: "center",
        },
        animatedStyle,
      ]}
    >
      <ThreadFace thread={bot} project={project} size={faceSize} />
      {dot ? (
        <View
          className={cn(
            "absolute overflow-hidden rounded-full border-screen",
            BOT_DOT_CLASS_NAME[dot],
          )}
          style={BOT_ROW_DOT_STYLE}
        >
          <DelegatingHalves status={dot} />
        </View>
      ) : null}
    </Reanimated.View>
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

/**
 * Unified frosted header bots row + shared-element morphing Liquid Glass modal.
 * At rest, renders edge-to-edge inside the frosted header mist; pulling down blooms a floating
 * Liquid Glass modal while lifting the avatars straight out of the header into the modal rows.
 */
const BotsModal = memo(function BotsModal(props: {
  readonly bots: ReadonlyArray<EnvironmentThreadShell>;
  readonly summariesByKey: ReadonlyMap<string, ThreadStatusSummaryEntry>;
  readonly isRefreshingSummaries: boolean;
  readonly onRefreshSummaries: () => void;
  readonly topInset: number;
  readonly faceSize: number;
  readonly slotsPerRow: number;
  readonly barHeight: number;
  readonly maxModalHeight: number;
  readonly bodyHeight: number;
  readonly scrollViewportHeight: number;
  readonly pane: "screen" | "sidebar";
  readonly phase: MorphPhase;
  readonly morphProgress: SharedValue<number>;
  readonly onScrollOffsetChange: (offsetY: number) => void;
  readonly flightScrollOffset: number;
  readonly selectedThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly canOperateEnvironment: (
    environmentId: EnvironmentThreadShell["environmentId"],
  ) => boolean;
  readonly autoSettleOptOutEnvironmentIds: ReadonlySet<EnvironmentThreadShell["environmentId"]>;
  readonly botsGesture: StatusRailPanGesture;
  readonly dismissGesture: StatusRailPanGesture;
  readonly onOpenModal: () => void;
  readonly onCloseModal: () => void;
  readonly onSelectFromRail: (bot: EnvironmentThreadShell) => void;
  readonly onSelectFromModal: (thread: EnvironmentThreadShell) => void;
  readonly onSetThreadAutoSettle?:
    | ((thread: EnvironmentThreadShell, enabled: boolean) => void)
    | undefined;
  readonly headerPointerEvents?: "auto" | "none";
  readonly headerSlideStyle?: ReturnType<typeof useAnimatedStyle>;
}) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const isDarkMode = themeAppearance === "dark";
  const {
    bots,
    summariesByKey,
    isRefreshingSummaries,
    onRefreshSummaries,
    topInset,
    faceSize,
    slotsPerRow,
    barHeight,
    maxModalHeight,
    bodyHeight,
    scrollViewportHeight,
    pane,
    phase,
    morphProgress,
    onScrollOffsetChange,
    projectByKey,
    onOpenModal,
    onCloseModal,
    onSelectFromRail,
    onSelectFromModal,
  } = props;

  const barHeightValue = useSharedValue(barHeight);
  const modalHeightValue = useSharedValue(maxModalHeight);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps worklet modal heights aligned with live viewport and item counts
  useEffect(() => {
    barHeightValue.set(barHeight);
    modalHeightValue.set(maxModalHeight);
  }, [barHeight, barHeightValue, maxModalHeight, modalHeightValue]);

  const { visibleCount, overflowCount } = layoutBotRow(bots.length, slotsPerRow);
  const avatarTopPad = computeHeaderRowAvatarOffsetY(faceSize);
  const hitSlop = { top: 8, bottom: 8, left: BAR_FACE_GAP / 2, right: BAR_FACE_GAP / 2 };

  const botFlightActive = phase === "morphing" && bots.length > 0;

  const flightSlots = botFlightActive
    ? computeBotFlightSlots({
        botCount: bots.length,
        visibleCount,
        faceSize,
        topInset,
        scrollOffsetY: props.flightScrollOffset,
        scrollViewportHeight,
      })
    : [];

  const handleModalScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScrollOffsetChange(Math.max(0, event.nativeEvent.contentOffset.y));
    },
    [onScrollOffsetChange],
  );

  const headerFadeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(morphProgress.get(), [0, 0.28], [1, 0], Extrapolation.CLAMP),
  }));

  const modalCardStyle = useAnimatedStyle(() => {
    const p = morphProgress.get();
    const clamped = Math.max(0, Math.min(1, p));
    const startH = barHeightValue.get();
    const endH = modalHeightValue.get();
    const height = interpolate(p, [0, 1, 1.06], [startH, endH, endH + 10], Extrapolation.CLAMP);
    const translateY = interpolate(
      p,
      [0, 1, 1.06],
      [0, STATUS_MODAL_DROP_Y, STATUS_MODAL_DROP_Y + 8],
      Extrapolation.CLAMP,
    );
    const scale = interpolate(clamped, [0, 1], [0.96, 1], Extrapolation.CLAMP);
    const opacity = interpolate(clamped, [0, 0.16], [0, 1], Extrapolation.CLAMP);
    return {
      height,
      opacity,
      transform: [{ translateY }, { scale }],
    };
  });

  const modalHeaderStyle = useAnimatedStyle(() => {
    const p = morphProgress.get();
    return {
      opacity: interpolate(p, [0.22, 0.8], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateY: interpolate(p, [0.22, 0.85], [-6, 0], Extrapolation.CLAMP) }],
    };
  });

  const modalBodyStyle = useAnimatedStyle(() => {
    const p = morphProgress.get();
    return {
      opacity: interpolate(p, [0.28, 0.85], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateX: interpolate(p, [0.28, 0.9], [16, 0], Extrapolation.CLAMP) }],
    };
  });

  const modalHandleStyle = useAnimatedStyle(() => ({
    opacity: interpolate(morphProgress.get(), [0.45, 0.92], [0, 1], Extrapolation.CLAMP),
  }));

  const isCollapsed = phase === "collapsed";
  const isExpanded = phase === "expanded";
  const railActive = isCollapsed && (props.headerPointerEvents ?? "auto") === "auto";
  const dotBorderClass = pane === "sidebar" ? "border-drawer" : "border-screen";

  return (
    <>
      {/* Unified frosted header surface + edge-to-edge bots row (no separate pill below header) */}
      <Reanimated.View
        pointerEvents="box-none"
        style={[
          {
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: topInset + barHeight + HEADER_FROST_FEATHER,
          },
          props.headerSlideStyle,
        ]}
      >
        <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, headerFadeStyle]}>
          <HeaderFrostBackdrop topInset={topInset} rowHeight={barHeight} pane={pane} />
        </Reanimated.View>

        <View
          pointerEvents={railActive ? "auto" : "none"}
          style={{
            position: "absolute",
            top: topInset,
            left: 0,
            right: 0,
            height: barHeight,
          }}
        >
          <GestureDetector gesture={props.botsGesture}>
            <View className="min-w-0 flex-1">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Expand Bots (${{ count: bots.length }})`}
                onPress={onOpenModal}
                className="flex-1 justify-between"
                style={{
                  paddingLeft: BOTS_AREA_LEFT_PADDING,
                  paddingRight: BOTS_AREA_RIGHT_PADDING,
                  paddingTop: avatarTopPad,
                  paddingBottom: 3,
                }}
              >
                <View className="flex-row items-center" style={{ gap: BAR_FACE_GAP }}>
                  {bots.slice(0, visibleCount).map((bot) => {
                    const title = bot.title.trim() || gt`Untitled`;
                    const dot = resolveBotStatusDot(bot);
                    const project =
                      projectByKey.get(scopedProjectKey(bot.environmentId, bot.projectId)) ?? null;
                    return (
                      <Reanimated.View
                        key={scopedThreadKey(bot.environmentId, bot.id)}
                        style={[
                          { width: faceSize, height: faceSize },
                          botFlightActive ? { opacity: 0 } : headerFadeStyle,
                        ]}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt`Open ${{ title }}`}
                          hitSlop={hitSlop}
                          onPress={() => onSelectFromRail(bot)}
                          className="relative items-center justify-center"
                          style={({ pressed }) => ({
                            width: faceSize,
                            height: faceSize,
                            opacity: pressed ? 0.5 : dot !== null ? 1 : 0.86,
                          })}
                        >
                          <ThreadFace thread={bot} project={project} size={faceSize} />
                          {dot ? (
                            <View
                              className={cn(
                                "absolute overflow-hidden rounded-full",
                                dotBorderClass,
                                BOT_DOT_CLASS_NAME[dot],
                              )}
                              style={BOT_ROW_DOT_STYLE}
                            >
                              <DelegatingHalves status={dot} />
                            </View>
                          ) : null}
                        </Pressable>
                      </Reanimated.View>
                    );
                  })}
                  {overflowCount > 0 ? (
                    <Reanimated.View style={headerFadeStyle}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Show ${{ overflowCount }} more bots`}
                        hitSlop={hitSlop}
                        onPress={onOpenModal}
                        className="items-center justify-center rounded-full bg-foreground/12"
                        style={({ pressed }) => ({
                          width: faceSize,
                          height: faceSize,
                          opacity: pressed ? 0.5 : 1,
                        })}
                      >
                        <Text
                          allowFontScaling={false}
                          style={{ fontSize: Math.round(faceSize * 0.44) }}
                          className="font-t3-medium tabular-nums text-foreground-secondary"
                        >
                          +{overflowCount}
                        </Text>
                      </Pressable>
                    </Reanimated.View>
                  ) : null}
                </View>
              </Pressable>
            </View>
          </GestureDetector>

          {/* Subtle pull-down drag indicator centered along the bottom edge of the header */}
          <Reanimated.View
            pointerEvents="none"
            className="absolute right-0 bottom-0.5 left-0 items-center"
            style={headerFadeStyle}
          >
            <View className="h-[3px] w-8 rounded-full bg-foreground/15" />
          </Reanimated.View>
        </View>
      </Reanimated.View>

      {/* Floating Liquid Glass Modal that blooms below the header during pull-down */}
      {phase !== "collapsed" ? (
        <Reanimated.View
          pointerEvents={isExpanded ? "auto" : "none"}
          style={[
            {
              position: "absolute",
              top: topInset,
              left: STATUS_MODAL_MARGIN_X,
              right: STATUS_MODAL_MARGIN_X,
              borderRadius: STATUS_MODAL_RADIUS,
              borderCurve: "continuous",
              overflow: "hidden",
              ...(Platform.OS === "ios"
                ? {
                    shadowColor: "#000000",
                    shadowOffset: { width: 0, height: 14 },
                    shadowOpacity: isDarkMode ? 0.38 : 0.16,
                    shadowRadius: 28,
                  }
                : { elevation: 12 }),
            },
            modalCardStyle,
          ]}
        >
          <AnimatedGlassSurface
            chrome="none"
            glassEffectStyle="regular"
            tintColor={null}
            fallbackClassName="border border-border/70"
            pointerEvents="none"
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: STATUS_MODAL_RADIUS,
              borderCurve: "continuous",
            }}
          >
            {null}
          </AnimatedGlassSurface>

          <GestureDetector gesture={props.dismissGesture}>
            <Reanimated.View
              className="flex-row items-center justify-between border-b border-foreground/10 px-4"
              style={[{ height: MODAL_HEADER_HEIGHT }, modalHeaderStyle]}
            >
              <View className="flex-row items-center gap-2">
                <Text
                  accessibilityRole="header"
                  className="font-t3-semibold text-sm text-foreground"
                >{gt`Bots`}</Text>
                <Text className="text-xs tabular-nums text-foreground-muted">{bots.length}</Text>
              </View>
              <View className="flex-row items-center gap-1.5">
                {bots.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Refresh status summaries`}
                    hitSlop={10}
                    onPress={onRefreshSummaries}
                    className="items-center justify-center rounded-full bg-foreground/8 p-1.5"
                    style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
                  >
                    <SymbolView
                      name="arrow.clockwise"
                      size={12}
                      tintColorClassName={
                        isRefreshingSummaries
                          ? "accent-adaptive-sky-600-400"
                          : "accent-foreground-secondary"
                      }
                      type="monochrome"
                    />
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Collapse`}
                  hitSlop={10}
                  onPress={onCloseModal}
                  className="items-center justify-center rounded-full bg-foreground/8 p-1.5"
                  style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
                >
                  <SymbolView
                    name="chevron.up"
                    size={12}
                    tintColorClassName="accent-foreground-secondary"
                    type="monochrome"
                  />
                </Pressable>
              </View>
            </Reanimated.View>
          </GestureDetector>

          <Reanimated.View style={[{ flex: 1 }, modalBodyStyle]}>
            <ScrollView
              bounces={bodyHeight > scrollViewportHeight}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              scrollEventThrottle={16}
              onScroll={handleModalScroll}
              style={{ flex: 1 }}
            >
              {bots.map((bot, index) => {
                const threadKey = scopedThreadKey(bot.environmentId, bot.id);
                const project =
                  projectByKey.get(scopedProjectKey(bot.environmentId, bot.projectId)) ?? null;
                return (
                  <BotCurtainRow
                    key={threadKey}
                    thread={bot}
                    project={project}
                    selected={threadKey === props.selectedThreadKey}
                    canOperate={props.canOperateEnvironment(bot.environmentId)}
                    autoSettleOptOutSupported={props.autoSettleOptOutEnvironmentIds.has(
                      bot.environmentId,
                    )}
                    showDivider={index < bots.length - 1}
                    hideAvatar={botFlightActive}
                    activeClock={isExpanded}
                    summaryEntry={summariesByKey.get(threadKey) ?? null}
                    onSelect={onSelectFromModal}
                    onSetAutoSettle={props.onSetThreadAutoSettle}
                  />
                );
              })}
            </ScrollView>
          </Reanimated.View>

          <GestureDetector gesture={props.dismissGesture}>
            <Reanimated.View style={modalHandleStyle}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Collapse`}
                onPress={onCloseModal}
                className="items-center justify-center"
                style={{ height: MODAL_HANDLE_HEIGHT }}
              >
                <View className="h-1 w-10 rounded-full bg-foreground/20" />
              </Pressable>
            </Reanimated.View>
          </GestureDetector>
        </Reanimated.View>
      ) : null}

      {/* Screen-space 120fps Shared-Element Flight layer (unclipped across header -> glass modal) */}
      {botFlightActive ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {flightSlots.map((slot) => {
            if (!slot.visibleInModal) return null;
            const bot = bots[slot.index];
            if (!bot) return null;
            const project =
              projectByKey.get(scopedProjectKey(bot.environmentId, bot.projectId)) ?? null;
            return (
              <FlyingBotAvatar
                key={scopedThreadKey(bot.environmentId, bot.id)}
                bot={bot}
                project={project}
                faceSize={faceSize}
                slot={slot}
                morphProgress={morphProgress}
              />
            );
          })}
        </View>
      ) : null}
    </>
  );
});

export const PinnedBotsBar = memo(function PinnedBotsBar(props: {
  readonly bots: ReadonlyArray<EnvironmentThreadShell>;
  readonly topInset: number;
  readonly faceSize: number;
  readonly slotsPerRow: number;
  readonly barHeight: number;
  readonly pane?: "screen" | "sidebar";
  readonly selectedThreadKey: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly canOperateEnvironment: (
    environmentId: EnvironmentThreadShell["environmentId"],
  ) => boolean;
  readonly autoSettleOptOutEnvironmentIds: ReadonlySet<EnvironmentThreadShell["environmentId"]>;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onSetThreadAutoSettle?:
    | ((thread: EnvironmentThreadShell, enabled: boolean) => void)
    | undefined;
}) {
  const gt = useGT();
  const { height: windowHeight } = useWindowDimensions();
  const { bots, topInset, faceSize, slotsPerRow, barHeight, projectByKey, onSelectThread } = props;
  const pane = props.pane ?? "screen";
  const summariesByKey = useThreadStatusSummaries();
  const [phase, setPhase] = useState<MorphPhase>("collapsed");
  const [flightScrollOffset, setFlightScrollOffset] = useState(0);
  const modalScrollOffset = useSharedValue(0);

  const modalOpen = phase !== "collapsed";
  const isRefreshingSummaries = bots.some(
    (thread) => summariesByKey.get(scopedThreadKey(thread.environmentId, thread.id))?.loading,
  );
  const { bodyHeight, maxCurtainHeight, scrollViewportHeight } = computeStatusRailCurtainMetrics(
    windowHeight,
    bots.length,
  );

  const morphProgress = useSharedValue(0);
  const modalHeightValue = useSharedValue(maxCurtainHeight);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps worklet drag distance scaled to the live modal height
  useEffect(() => {
    modalHeightValue.set(maxCurtainHeight);
  }, [maxCurtainHeight, modalHeightValue]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches cached + LLM summaries for visible modal rows while open
  useEffect(() => {
    if (!modalOpen || bots.length === 0) return;
    requestThreadStatusSummaries(bots);
  }, [modalOpen, bots]);

  const handleRefreshSummaries = useCallback(() => {
    if (bots.length === 0) return;
    requestThreadStatusSummaries(bots, { force: true });
  }, [bots]);

  const finishCollapse = useCallback(() => {
    setPhase("collapsed");
  }, []);

  const handleScrollOffsetChange = useCallback(
    (offsetY: number) => {
      modalScrollOffset.set(offsetY);
    },
    [modalScrollOffset],
  );

  const beginMorphOpen = useCallback(() => {
    Keyboard.dismiss();
    modalScrollOffset.set(0);
    setFlightScrollOffset(0);
    setPhase("morphing");
  }, [modalScrollOffset]);

  const beginMorphClose = useCallback(() => {
    setFlightScrollOffset(modalScrollOffset.get());
    setPhase("morphing");
  }, [modalScrollOffset]);

  const openModal = useCallback(() => {
    beginMorphOpen();
    morphProgress.set(
      withSpring(1, CURTAIN_SPRING, (finished) => {
        if (finished) runOnJS(setPhase)("expanded");
      }),
    );
  }, [beginMorphOpen, morphProgress]);

  const closeModal = useCallback(() => {
    beginMorphClose();
    morphProgress.set(
      withSpring(0, CURTAIN_SPRING, (finished) => {
        if (finished) runOnJS(finishCollapse)();
      }),
    );
  }, [beginMorphClose, finishCollapse, morphProgress]);

  const handleSelectFromModal = useCallback(
    (thread: EnvironmentThreadShell) => {
      closeModal();
      onSelectThread(thread);
    },
    [closeModal, onSelectThread],
  );

  const botsPanGesture = useMemo(
    () =>
      createPanGesture()
        .activeOffsetY(8)
        .failOffsetX([-16, 16])
        .onStart(() => {
          runOnJS(beginMorphOpen)();
        })
        .onUpdate((event) => {
          const span = Math.max(120, modalHeightValue.get() - barHeight);
          morphProgress.set(Math.max(0, Math.min(1.06, event.translationY / span)));
        })
        .onEnd((event) => {
          if (morphProgress.get() > 0.22 || event.velocityY > 420) {
            morphProgress.set(
              withSpring(1, CURTAIN_SPRING, (finished) => {
                if (finished) runOnJS(setPhase)("expanded");
              }),
            );
          } else {
            morphProgress.set(
              withSpring(0, CURTAIN_SPRING, (finished) => {
                if (finished) runOnJS(finishCollapse)();
              }),
            );
          }
        }),
    [barHeight, beginMorphOpen, finishCollapse, modalHeightValue, morphProgress],
  );

  const dismissPanGesture = useMemo(
    () =>
      createPanGesture()
        .activeOffsetY([-8, 8])
        .failOffsetX([-20, 20])
        .onStart(() => {
          runOnJS(beginMorphClose)();
        })
        .onUpdate((event) => {
          const span = Math.max(120, modalHeightValue.get() - barHeight);
          morphProgress.set(Math.max(0, Math.min(1.05, 1 + event.translationY / span)));
        })
        .onEnd((event) => {
          if (morphProgress.get() < 0.78 || event.velocityY < -420) {
            morphProgress.set(
              withSpring(0, CURTAIN_SPRING, (finished) => {
                if (finished) runOnJS(finishCollapse)();
              }),
            );
          } else {
            morphProgress.set(
              withSpring(1, CURTAIN_SPRING, (finished) => {
                if (finished) runOnJS(setPhase)("expanded");
              }),
            );
          }
        }),
    [barHeight, beginMorphClose, finishCollapse, modalHeightValue, morphProgress],
  );

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(morphProgress.get(), [0, 1], [0, 1], Extrapolation.CLAMP),
  }));

  if (!modalOpen && bots.length === 0) return null;

  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 30 }]}>
      <StatusGlassBackdrop
        active={phase !== "collapsed"}
        opacityStyle={backdropStyle}
        accessibilityLabel={gt`Close Bots`}
        onPress={closeModal}
      />

      <BotsModal
        bots={bots}
        summariesByKey={summariesByKey}
        isRefreshingSummaries={isRefreshingSummaries}
        onRefreshSummaries={handleRefreshSummaries}
        topInset={topInset}
        faceSize={faceSize}
        slotsPerRow={slotsPerRow}
        barHeight={barHeight}
        maxModalHeight={maxCurtainHeight}
        bodyHeight={bodyHeight}
        scrollViewportHeight={scrollViewportHeight}
        pane={pane}
        phase={phase}
        morphProgress={morphProgress}
        onScrollOffsetChange={handleScrollOffsetChange}
        flightScrollOffset={flightScrollOffset}
        selectedThreadKey={props.selectedThreadKey}
        projectByKey={projectByKey}
        canOperateEnvironment={props.canOperateEnvironment}
        autoSettleOptOutEnvironmentIds={props.autoSettleOptOutEnvironmentIds}
        botsGesture={botsPanGesture}
        dismissGesture={dismissPanGesture}
        onOpenModal={openModal}
        onCloseModal={closeModal}
        onSelectFromRail={onSelectThread}
        onSelectFromModal={handleSelectFromModal}
        onSetThreadAutoSettle={props.onSetThreadAutoSettle}
      />
    </View>
  );
});
