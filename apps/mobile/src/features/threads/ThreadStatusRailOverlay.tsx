import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { CommonActions, StackActions } from "@react-navigation/native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { useGT } from "gt-react-native";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import {
  Extrapolation,
  interpolate,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { FullWindowOverlay } from "react-native-screens";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { useStableCallback } from "../../lib/useStableCallback";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import {
  startOpeningEnvironmentThread,
  steadyNavigationThreadShellsAtom,
  threadEnvironment,
} from "../../state/threads";
import {
  mergeLatchedRunningRows,
  refreshLiveWorkingActivities,
  requestThreadStatusSummaries,
  useThreadStatusSummaries,
} from "../../state/threadStatusSummary";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { shouldOpenThreadAsBotModal } from "./botNavigation";
import {
  computeStatusRailCurtainMetrics,
  CURTAIN_SPRING,
  RunningCurtainRow,
  StatusGlassBackdrop,
} from "./PinnedBotsBar";
import { isNeedsYouStatus, selectActivityThreads } from "./botThreads";
import { MODAL_EMPTY_HEIGHT, MODAL_HANDLE_HEIGHT, MODAL_HEADER_HEIGHT } from "./statusRailMorph";
import { ACTIVE_EDGE_TAKE as take } from "./edge/activeEdgeTake";
import { useEdgeActivity } from "./edge/edgeActivity";
import { type EdgeDrag, EdgeDragContext } from "./edge/EdgeDragArea";
import { edgeBubbleShowsOnRoute, edgeCardSpan } from "./edge/edgeGeometry";
import { EdgeStatusLayer } from "./edge/EdgeStatusLayer";
import { useThreadListNow } from "./use-thread-list-now";

const LIVE_ACTIVITY_POLL_MS = 3_000;
// Runs only under Reduce Motion, where Reanimated would otherwise skip the crossfade.
const REDUCED_MOTION_FADE = { duration: 240, reduceMotion: ReduceMotion.Never } as const;
const HIDDEN_SCROLL_EDGE_EFFECTS = {
  top: "hidden",
  bottom: "hidden",
  left: "hidden",
  right: "hidden",
} as const;

function readBubbleShowsFromRoot(): boolean {
  if (!rootNavigationRef.isReady()) return false;
  const route = rootNavigationRef.getCurrentRoute();
  if (!route) return false;
  const options = rootNavigationRef.getCurrentOptions() as
    | { readonly presentation?: string; readonly headerShown?: boolean }
    | undefined;
  return edgeBubbleShowsOnRoute({
    name: route.name,
    presentation: options?.presentation,
    headerShown: options?.headerShown,
  });
}

function readActiveThreadKeyFromRoot(): string | null {
  if (!rootNavigationRef.isReady()) return null;
  const route = rootNavigationRef.getCurrentRoute();
  if (!route || (route.name !== "Thread" && route.name !== "BotThread")) return null;
  const params = route.params as
    | { readonly environmentId?: string | string[]; readonly threadId?: string | string[] }
    | undefined;
  const envRaw = Array.isArray(params?.environmentId)
    ? params.environmentId[0]
    : params?.environmentId;
  const threadRaw = Array.isArray(params?.threadId) ? params.threadId[0] : params?.threadId;
  if (!envRaw || !threadRaw) return null;
  return scopedThreadKey(EnvironmentId.make(envRaw), ThreadId.make(threadRaw));
}

/**
 * App-wide Active Threads bubble on the right screen edge, and its Attention card. `children` are
 * the screens under it, which hold an `EdgeDragArea` for pulls that start beside the bubble.
 */
export const GlobalStatusOrbHost = memo(function GlobalStatusOrbHost(props: {
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const setAutoSettleCommand = useAtomCommand(threadEnvironment.setAutoSettle, {
    label: "set auto settle",
    reportFailure: false,
  });
  const threads = useAtomValue(steadyNavigationThreadShellsAtom);
  const reduceMotion = useReducedMotion();
  const activity = useEdgeActivity();
  const [bubbleShows, setBubbleShows] = useState(readBubbleShowsFromRoot);
  const projects = useProjects();
  const { settlementEnvironmentIds, snoozeEnvironmentIds, autoSettleOptOutEnvironmentIds } =
    useAtomValue(threadListEnvironmentsAtom);
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const queuedThreadKeys = useQueuedThreadKeys();
  const now = useThreadListNow(threads);

  const summariesByKey = useThreadStatusSummaries();
  const [activeThreadKey, setActiveThreadKey] = useState<string | null>(() =>
    readActiveThreadKeyFromRoot(),
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [latchedRunningKeys, setLatchedRunningKeys] = useState<ReadonlyArray<string>>([]);

  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  }, [projects]);

  const { threads: activityThreads, statuses } = useMemo(
    () =>
      selectActivityThreads({
        threads,
        now,
        environmentId: null,
        settlementEnvironmentIds,
        snoozeEnvironmentIds,
        queuedThreadKeys,
      }),
    [threads, now, settlementEnvironmentIds, snoozeEnvironmentIds, queuedThreadKeys],
  );

  const allThreadsByKey = useMemo(() => {
    const map = new Map<string, EnvironmentThreadShell>();
    for (const thread of threads) {
      map.set(scopedThreadKey(thread.environmentId, thread.id), thread);
    }
    return map;
  }, [threads]);

  const latchedRunningKeySet = useMemo(() => new Set(latchedRunningKeys), [latchedRunningKeys]);
  const runningRows = useMemo(
    () =>
      mergeLatchedRunningRows({
        open: modalOpen,
        latchedRunningKeys,
        runningThreads: activityThreads,
        allThreadsByKey,
      }),
    [activityThreads, allThreadsByKey, latchedRunningKeys, modalOpen],
  );

  const isRefreshingSummaries = runningRows.some(
    (thread) => summariesByKey.get(scopedThreadKey(thread.environmentId, thread.id))?.loading,
  );
  const { bodyHeight, maxCurtainHeight, scrollViewportHeight } = computeStatusRailCurtainMetrics(
    windowHeight,
    runningRows.length,
  );
  const modalProgress = useSharedValue(0);
  const springModal = useCallback(
    (to: 0 | 1, onEnd?: () => void) => {
      const settled = (finished?: boolean) => {
        "worklet";
        if (finished && onEnd) runOnJS(onEnd)();
      };
      modalProgress.set(
        reduceMotion
          ? withTiming(to, REDUCED_MOTION_FADE, settled)
          : withSpring(to, CURTAIN_SPRING, settled),
      );
    },
    [modalProgress, reduceMotion],
  );

  const mountModal = useCallback(() => {
    Keyboard.dismiss();
    const initialRunningKeys = activityThreads.map((thread) =>
      scopedThreadKey(thread.environmentId, thread.id),
    );
    setLatchedRunningKeys(initialRunningKeys);
    setModalOpen(true);
  }, [activityThreads]);
  const openModal = useCallback(() => {
    mountModal();
    springModal(1);
  }, [mountModal, springModal]);

  const runningCount = statuses.filter((status) => status === "working").length;
  const needsYouCount = statuses.filter(isNeedsYouStatus).length;
  const ticks = activityThreads.map((thread, index) => ({
    key: scopedThreadKey(thread.environmentId, thread.id),
    status: statuses[index]!,
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to root navigation state so the modal highlights the open thread and the bubble knows its screen
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    const syncBubble = () => setBubbleShows(readBubbleShowsFromRoot());
    const syncRoute = () => {
      setActiveThreadKey(readActiveThreadKeyFromRoot());
      syncBubble();
    };
    whenRootNavigationReady(() => {
      if (cancelled) return;
      syncRoute();
      const stopState = rootNavigationRef.addListener("state", syncRoute);
      // A new route's options, which say whether it's a sheet, land after its state does.
      const stopOptions = rootNavigationRef.addListener("options", syncBubble);
      unsubscribe = () => {
        stopState();
        stopOptions();
      };
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches cached + LLM summaries for visible modal rows while open
  useEffect(() => {
    if (!modalOpen || runningRows.length === 0) return;
    requestThreadStatusSummaries(runningRows);
  }, [modalOpen, runningRows]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls zero-LLM live currentActivity for working threads while modal is open
  useEffect(() => {
    if (!modalOpen) return;
    const workingVisible = runningRows.filter(isThreadWorking);
    if (workingVisible.length === 0) return;
    const timer = setInterval(() => {
      refreshLiveWorkingActivities(workingVisible);
    }, LIVE_ACTIVITY_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [modalOpen, runningRows]);

  const handleRefreshSummaries = useCallback(() => {
    if (runningRows.length === 0) return;
    requestThreadStatusSummaries(runningRows, { force: true });
  }, [runningRows]);

  const finishCloseModal = useCallback(() => {
    setModalOpen(false);
    setLatchedRunningKeys([]);
  }, []);

  const canOperateEnvironment = useCallback(
    (environmentId: EnvironmentThreadShell["environmentId"]) => {
      const perms =
        rowPermissionsByEnvironmentId.get(environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
      return perms.canOperateThread && !perms.triageOnly;
    },
    [rowPermissionsByEnvironmentId],
  );

  const handleSetThreadAutoSettle = useCallback(
    (thread: EnvironmentThreadShell, enabled: boolean) => {
      void setAutoSettleCommand({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, enabled },
      });
    },
    [setAutoSettleCommand],
  );

  const closeModal = useCallback(() => {
    springModal(0, finishCloseModal);
  }, [finishCloseModal, springModal]);
  const endBubbleDrag = useCallback(
    (open: boolean) => {
      if (open) springModal(1);
      else closeModal();
    },
    [closeModal, springModal],
  );

  const handleSelectThread = useCallback(
    (thread: EnvironmentThreadShell) => {
      closeModal();
      if (!rootNavigationRef.isReady()) return;
      const target = {
        environmentId: String(thread.environmentId),
        threadId: String(thread.id),
      };
      startOpeningEnvironmentThread(thread.environmentId, thread.id);
      if (shouldOpenThreadAsBotModal(thread)) {
        const current = rootNavigationRef.getCurrentRoute();
        if (current?.name === "BotThread") {
          rootNavigationRef.dispatch(CommonActions.setParams(target));
        } else {
          rootNavigationRef.dispatch(StackActions.push("BotThread", target));
        }
        return;
      }
      const threadKey = scopedThreadKey(thread.environmentId, thread.id);
      if (threadKey === activeThreadKey) return;
      rootNavigationRef.dispatch(selectWorkspaceDetail({ name: "Thread", params: target }));
    },
    [activeThreadKey, closeModal],
  );

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(modalProgress.get(), [0, 1], [0, 1], Extrapolation.CLAMP),
  }));

  // Before any thread exists the card would be empty.
  const hasDestination = threads.length > 0;
  const visible = (bubbleShows && hasDestination) || modalOpen;
  const onDragStart = useStableCallback(mountModal);
  const onDragEnd = useStableCallback(endBubbleDrag);
  // Stays on while open, or a pull would cancel itself as the card mounts.
  const dragEnabled = visible && (modalOpen || activity !== "swiping");
  const dragSpan = edgeCardSpan(windowWidth, take.docked);
  const edgeDrag = useMemo(
    (): EdgeDrag => ({
      enabled: dragEnabled,
      span: dragSpan,
      progress: modalProgress,
      onStart: onDragStart,
      onEnd: onDragEnd,
    }),
    [dragEnabled, dragSpan, modalProgress, onDragStart, onDragEnd],
  );
  if (Platform.OS !== "ios" && !modalOpen) return props.children;

  const scrollList = (
    <ScrollView
      directionalLockEnabled
      bounces={bodyHeight > scrollViewportHeight}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustContentInsets={false}
      style={{ flex: 1 }}
    >
      {runningRows.length === 0 ? (
        <View className="items-center justify-center px-4" style={{ height: MODAL_EMPTY_HEIGHT }}>
          <Text className="text-sm text-foreground-muted">
            {gt`Nothing running or waiting on you`}
          </Text>
        </View>
      ) : (
        runningRows.map((thread, index) => {
          const threadKey = scopedThreadKey(thread.environmentId, thread.id);
          const project =
            projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null;
          const wasLatchedRunning = !isThreadWorking(thread) && latchedRunningKeySet.has(threadKey);
          return (
            <RunningCurtainRow
              key={threadKey}
              thread={thread}
              project={project}
              selected={threadKey === activeThreadKey}
              canOperate={canOperateEnvironment(thread.environmentId)}
              autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
              showDivider={index < runningRows.length - 1}
              activeClock={modalOpen}
              wasLatchedRunning={wasLatchedRunning}
              summaryEntry={summariesByKey.get(threadKey) ?? null}
              onSelect={handleSelectThread}
              onSetAutoSettle={handleSetThreadAutoSettle}
            />
          );
        })
      )}
    </ScrollView>
  );

  const overlay = (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 100 }]}>
      {modalOpen ? (
        <StatusGlassBackdrop
          active={modalOpen}
          opacityStyle={backdropStyle}
          accessibilityLabel={gt`Close Attention`}
          onPress={closeModal}
        />
      ) : null}

      <EdgeStatusLayer
        take={take}
        ticks={ticks}
        visible={visible}
        activity={modalOpen ? "rest" : activity}
        open={modalOpen}
        progress={modalProgress}
        cardHeight={maxCurtainHeight}
        accessibilityLabel={gt`Attention: running threads (${{ count: runningCount }}), waiting on you (${{ waiting: needsYouCount }})`}
        accessibilityHint={gt`Opens Attention. Swipe right to close.`}
        onOpen={openModal}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        <View
          className="flex-row items-center justify-between border-b border-foreground/10 px-4"
          style={{ height: MODAL_HEADER_HEIGHT }}
        >
          <View className="flex-row items-center gap-2">
            <SymbolView
              name="circle.dashed"
              size={12}
              tintColorClassName="accent-adaptive-sky-600-400"
              type="monochrome"
            />
            <Text
              accessibilityRole="header"
              className="font-t3-semibold text-sm text-foreground"
            >{gt`Attention`}</Text>
            <Text className="text-xs tabular-nums text-adaptive-sky-600-400">
              {runningRows.length}
            </Text>
          </View>
          <View className="flex-row items-center gap-1.5">
            {runningRows.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Refresh status summaries`}
                hitSlop={10}
                onPress={handleRefreshSummaries}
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
              accessibilityLabel={gt`Close`}
              hitSlop={10}
              onPress={closeModal}
              className="items-center justify-center rounded-full bg-foreground/8 p-1.5"
              style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
            >
              <SymbolView
                name="xmark"
                size={12}
                tintColorClassName="accent-foreground-secondary"
                type="monochrome"
              />
            </Pressable>
          </View>
        </View>

        {Platform.OS === "ios" ? (
          <NativeScrollViewMarker
            style={{ flex: 1 }}
            scrollEdgeEffects={HIDDEN_SCROLL_EDGE_EFFECTS}
          >
            {scrollList}
          </NativeScrollViewMarker>
        ) : (
          scrollList
        )}

        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Close`}
            onPress={closeModal}
            className="items-center justify-center"
            style={{ height: MODAL_HANDLE_HEIGHT }}
          >
            <View className="h-1 w-10 rounded-full bg-foreground/20" />
          </Pressable>
        </View>
      </EdgeStatusLayer>
    </View>
  );

  return Platform.OS === "ios" ? (
    // The overlay always holds the bubble; VoiceOver may only be confined to it while the card is open.
    <EdgeDragContext value={edgeDrag}>
      {props.children}
      <FullWindowOverlay unstable_accessibilityContainerViewIsModal={modalOpen}>
        {overlay}
      </FullWindowOverlay>
    </EdgeDragContext>
  ) : (
    <>
      {props.children}
      {overlay}
    </>
  );
});
