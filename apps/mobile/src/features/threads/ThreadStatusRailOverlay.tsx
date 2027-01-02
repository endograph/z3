import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useAtomValue } from "@effect/atom-react";

import {
  attentionTree,
  toggleAttentionBranch,
  botOrderTimeMs,
  sortBotThreads,
} from "@t3tools/client-runtime/state/bots";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { useGT } from "gt-react-native";
import * as Haptics from "expo-haptics";
import {
  memo,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";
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
import { cn } from "../../lib/cn";
import { useStableCallback } from "../../lib/useStableCallback";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import {
  startOpeningEnvironmentThread,
  environmentThreadShells,
  steadyNavigationThreadShellsAtom,
  takenOverBotsAtom,
  threadEnvironment,
} from "../../state/threads";
import {
  mergeLatchedRunningRows,
  requestThreadStatusSummaries,
  useThreadStatusSummaries,
} from "../../state/threadStatusSummary";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspacePicker } from "../home/home-list-options";
import { WorkspaceList, workspaceListHeight } from "../home/WorkspaceList";
import { useMyThreads } from "../multiplayer/useMultiplayer";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { botOrder } from "./botOrder";
import {
  BotCurtainRow,
  computeStatusRailCurtainMetrics,
  CURTAIN_SPRING,
  RunningCurtainRow,
  StatusGlassBackdrop,
} from "./PinnedBotsBar";
import { isNeedsYouStatus, partitionBotThreads, selectActivityThreads } from "./botThreads";
import { MODAL_EMPTY_HEIGHT, MODAL_HEADER_HEIGHT } from "./statusRailMorph";
import { ACTIVE_EDGE_TAKE as take } from "./edge/activeEdgeTake";
import { useEdgeActivity } from "./edge/edgeActivity";
import { type EdgeDrag, EdgeDragContext } from "./edge/EdgeDragArea";
import { EdgeCardPanels } from "./edge/EdgeCardPanels";
import { edgeBubbleShowsOnRoute, edgeCardSpan, type EdgeTarget } from "./edge/edgeGeometry";
import { botsEnabledAtom, tideEnabledAtom } from "../../state/botsAndTide";
import { EdgeStatusLayer } from "./edge/EdgeStatusLayer";
import { EDGE_TARGET_ICONS } from "./edge/EdgeTargetGuide";
import { useEdgePull } from "./edge/useEdgePull";
import { useThreadListNow } from "./use-thread-list-now";

const NO_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];
const noShellsAtom = Atom.make(NO_THREADS);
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
  if (route?.name !== "Thread") return null;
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

function CardScrollList(props: { readonly bounces: boolean; readonly children: ReactNode }) {
  const list = (
    <ScrollView
      directionalLockEnabled
      bounces={props.bounces}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustContentInsets={false}
      style={{ flex: 1 }}
    >
      {props.children}
    </ScrollView>
  );
  return Platform.OS === "ios" ? (
    <NativeScrollViewMarker style={{ flex: 1 }} scrollEdgeEffects={HIDDEN_SCROLL_EDGE_EFFECTS}>
      {list}
    </NativeScrollViewMarker>
  ) : (
    list
  );
}

function CardEmptyState(props: { readonly text: string }) {
  return (
    <View className="items-center justify-center px-4" style={{ height: MODAL_EMPTY_HEIGHT }}>
      <Text className="text-sm text-foreground-muted">{props.text}</Text>
    </View>
  );
}

function CardTargetButton(props: {
  readonly target: EdgeTarget;
  readonly selected: boolean;
  readonly label: string;
  readonly onPress: (target: EdgeTarget) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      hitSlop={{ top: 10, bottom: 10, left: 3, right: 3 }}
      onPress={() => props.onPress(props.target)}
      className={cn(
        "items-center justify-center rounded-full px-2.5 py-1.5",
        props.selected && "bg-foreground/12",
      )}
      style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
    >
      <SymbolView
        name={EDGE_TARGET_ICONS[props.target]}
        size={14}
        tintColorClassName={
          props.selected ? "accent-adaptive-sky-600-400" : "accent-foreground-secondary"
        }
        type="monochrome"
      />
    </Pressable>
  );
}

/**
 * App-wide Active Threads bubble on the right screen edge, and its card: Attention, Bots when
 * the pull goes up, or Workspaces when it goes down. `children` are the screens under it, which hold an `EdgeDragArea` for pulls that
 * start beside the bubble.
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
  const tideEnabled = useAtomValue(tideEnabledAtom);
  const botsEnabled = useAtomValue(botsEnabledAtom);
  // Turned off it keeps its place in the tree: taking it out would remount every screen under it.
  const threads = useMyThreads(
    useAtomValue(tideEnabled ? steadyNavigationThreadShellsAtom : noShellsAtom),
  );
  const takenOverBots = useMyThreads(useAtomValue(botsEnabled ? takenOverBotsAtom : noShellsAtom));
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
  const [target, setTarget] = useState<EdgeTarget>("attention");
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
  const parentRows = useMemo(
    () =>
      mergeLatchedRunningRows({
        open: modalOpen,
        latchedRunningKeys,
        runningThreads: activityThreads,
        allThreadsByKey,
      }),
    [activityThreads, allThreadsByKey, latchedRunningKeys, modalOpen],
  );

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const attentionOpen = modalOpen && target === "attention";
  const shells = useMyThreads(
    useAtomValue(attentionOpen ? environmentThreadShells.quietThreadShellsAtom : noShellsAtom),
  );
  const tree = useMemo(
    () => (attentionOpen ? attentionTree(parentRows, shells, expanded) : null),
    [attentionOpen, parentRows, shells, expanded],
  );
  const runningRows = tree?.rows ?? parentRows;
  const toggleBranch = useCallback(
    (key: string) => setExpanded((previous) => toggleAttentionBranch(previous, key)),
    [],
  );
  const unsortedBots = useMemo(
    () =>
      modalOpen && botsEnabled
        ? partitionBotThreads({
            threads: [...threads, ...takenOverBots],
            now,
            environmentId: null,
            settlementEnvironmentIds,
            snoozeEnvironmentIds,
            queuedThreadKeys,
          }).bots
        : NO_THREADS,
    [
      modalOpen,
      botsEnabled,
      threads,
      takenOverBots,
      now,
      settlementEnvironmentIds,
      snoozeEnvironmentIds,
      queuedThreadKeys,
    ],
  );
  const botOrderMs = botOrderTimeMs(unsortedBots, Date.parse(now));
  const botOrderKeyOf = useAtomValue(botOrder.orderKeyOfAtom);
  const bots = useMemo(
    () => sortBotThreads(unsortedBots, botOrderMs, botOrderKeyOf),
    [unsortedBots, botOrderMs, botOrderKeyOf],
  );
  // The bot rows render just after the card starts out, not in the frame that has to start it.
  const deferredOpen = useDeferredValue(modalOpen);
  const botsMounted = target === "bots" || deferredOpen;

  const shownRows = target === "bots" ? bots : target === "workspaces" ? NO_THREADS : runningRows;
  const isRefreshingSummaries = shownRows.some(
    (thread) => summariesByKey.get(scopedThreadKey(thread.environmentId, thread.id))?.loading,
  );
  const attentionMetrics = computeStatusRailCurtainMetrics(
    windowHeight,
    runningRows.length,
    0,
    (tree?.emptyBranches ?? 0) * 32,
  );
  const botsMetrics = computeStatusRailCurtainMetrics(windowHeight, bots.length, 0);
  const workspaceCount = useWorkspacePicker().options.length;
  const workspacesHeight = workspaceListHeight(workspaceCount);
  const workspacesCardHeight = Math.min(
    Math.max(240, Math.round(windowHeight * 0.72)),
    MODAL_HEADER_HEIGHT + workspacesHeight,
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

  const mountModal = useStableCallback((next: EdgeTarget) => {
    Keyboard.dismiss();
    const initialRunningKeys = activityThreads.map((thread) =>
      scopedThreadKey(thread.environmentId, thread.id),
    );
    setLatchedRunningKeys(initialRunningKeys);
    setTarget(next);
    setModalOpen(true);
  });

  const runningCount = statuses.filter(
    (status) => status === "working" || status === "waiting",
  ).length;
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
    if (!modalOpen || shownRows.length === 0) return;
    requestThreadStatusSummaries(shownRows);
  }, [modalOpen, shownRows]);

  const handleRefreshSummaries = useCallback(() => {
    if (shownRows.length === 0) return;
    requestThreadStatusSummaries(shownRows, { force: true });
  }, [shownRows]);

  const finishCloseModal = useCallback(() => {
    setModalOpen(false);
    setTarget("attention");
    setLatchedRunningKeys([]);
    setExpanded(new Set());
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
  const handleCardDragEnd = useCallback(
    (open: boolean) => {
      if (open) springModal(1);
      else closeModal();
    },
    [closeModal, springModal],
  );

  const showTarget = useStableCallback((next: EdgeTarget) => {
    setTarget(next);
    void Haptics.selectionAsync();
  });
  const pull = useEdgePull({
    span: edgeCardSpan(windowWidth, take.docked),
    bots: botsEnabled,
    progress: modalProgress,
    onStart: useStableCallback(() => mountModal("attention")),
    onTarget: showTarget,
    onEnd: handleCardDragEnd,
  });
  const openModal = (next: EdgeTarget) => {
    pull.show(next, false);
    mountModal(next);
    springModal(1);
  };
  const switchTarget = (next: EdgeTarget) => {
    if (next === target) return;
    pull.show(next, true);
    showTarget(next);
  };

  const handleSelectThread = useCallback(
    (thread: EnvironmentThreadShell) => {
      closeModal();
      if (!rootNavigationRef.isReady()) return;
      const target = {
        environmentId: String(thread.environmentId),
        threadId: String(thread.id),
      };
      startOpeningEnvironmentThread(thread.environmentId, thread.id);
      const threadKey = scopedThreadKey(thread.environmentId, thread.id);
      if (threadKey === activeThreadKey) return;
      rootNavigationRef.dispatch(selectWorkspaceDetail({ name: "Thread", params: target }));
    },
    [activeThreadKey, closeModal],
  );

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(modalProgress.get(), [0, 1], [0, 1], Extrapolation.CLAMP),
  }));

  // Before any thread or workspace exists the card would be empty.
  const hasDestination = threads.length > 0 || workspaceCount > 0;
  const visible = tideEnabled && ((bubbleShows && hasDestination) || modalOpen);
  // Stays on while open, or a pull would cancel itself as the card mounts.
  const dragEnabled = visible && (modalOpen || activity !== "swiping");
  const edgeDrag = useMemo((): EdgeDrag => ({ enabled: dragEnabled, pull }), [dragEnabled, pull]);
  if (Platform.OS !== "ios" && !modalOpen) return props.children;

  const attentionList = (
    <CardScrollList bounces={attentionMetrics.bodyHeight > attentionMetrics.scrollViewportHeight}>
      {runningRows.length === 0 ? (
        <CardEmptyState text={gt`Nothing running or waiting on you`} />
      ) : (
        runningRows.map((thread, index) => {
          const threadKey = scopedThreadKey(thread.environmentId, thread.id);
          const project =
            projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null;
          const branch = tree?.branches.get(threadKey);
          const wasLatchedRunning =
            !isThreadWorking(thread) && (latchedRunningKeySet.has(threadKey) || !!branch?.depth);
          return (
            <View
              key={threadKey}
              style={{ marginStart: Math.min(branch?.depth ?? 0, 3) * 14 }}
              className={cn(branch?.depth && "border-l border-foreground/10")}
            >
              <RunningCurtainRow
                branch={branch}
                onToggleBranch={() => toggleBranch(threadKey)}
                thread={thread}
                project={project}
                selected={threadKey === activeThreadKey}
                canOperate={canOperateEnvironment(thread.environmentId)}
                autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
                showDivider={index < runningRows.length - 1}
                activeClock={modalOpen && target === "attention"}
                wasLatchedRunning={wasLatchedRunning}
                summaryEntry={summariesByKey.get(threadKey) ?? null}
                onSelect={handleSelectThread}
                onSetAutoSettle={handleSetThreadAutoSettle}
              />
            </View>
          );
        })
      )}
    </CardScrollList>
  );
  const botsList = botsMounted ? (
    <CardScrollList bounces={botsMetrics.bodyHeight > botsMetrics.scrollViewportHeight}>
      {bots.length === 0 ? (
        <CardEmptyState text={gt`No bots yet`} />
      ) : (
        bots.map((bot, index) => {
          const threadKey = scopedThreadKey(bot.environmentId, bot.id);
          return (
            <BotCurtainRow
              key={threadKey}
              thread={bot}
              project={projectByKey.get(scopedProjectKey(bot.environmentId, bot.projectId)) ?? null}
              selected={threadKey === activeThreadKey}
              canOperate={canOperateEnvironment(bot.environmentId)}
              autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(bot.environmentId)}
              showDivider={index < bots.length - 1}
              hideAvatar={false}
              activeClock={modalOpen && target === "bots"}
              summaryEntry={summariesByKey.get(threadKey) ?? null}
              onSelect={handleSelectThread}
              onSetAutoSettle={handleSetThreadAutoSettle}
            />
          );
        })
      )}
    </CardScrollList>
  ) : null;
  const workspacesList = (
    <CardScrollList bounces={workspacesHeight > workspacesCardHeight - MODAL_HEADER_HEIGHT}>
      <WorkspaceList onChosen={closeModal} />
    </CardScrollList>
  );
  const title =
    target === "bots" ? gt`Bots` : target === "workspaces" ? gt`Workspaces` : gt`Attention`;

  const overlay = (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 100 }]}>
      {modalOpen ? (
        <StatusGlassBackdrop
          active={modalOpen}
          opacityStyle={backdropStyle}
          accessibilityLabel={
            target === "bots"
              ? gt`Close Bots`
              : target === "workspaces"
                ? gt`Close Workspaces`
                : gt`Close Attention`
          }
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
        pull={pull}
        target={target}
        bots={botsEnabled}
        attentionHeight={attentionMetrics.maxCurtainHeight}
        botsHeight={botsMetrics.maxCurtainHeight}
        workspacesHeight={workspacesCardHeight}
        accessibilityLabel={gt`Attention: running threads (${{ count: runningCount }}), waiting on you (${{ waiting: needsYouCount }})`}
        accessibilityHint={gt`Opens Attention. Swipe right to close.`}
        accessibilityActions={[
          ...(botsEnabled ? [{ name: "bots", label: gt`Open Bots` }] : []),
          { name: "workspaces", label: gt`Open Workspaces` },
        ]}
        onAccessibilityAction={(name) => {
          if (name === "bots") openModal("bots");
          else if (name === "workspaces") openModal("workspaces");
        }}
        onOpen={() => openModal("attention")}
        onCardDragEnd={handleCardDragEnd}
      >
        <View
          className="flex-row items-center justify-between border-b border-foreground/10 px-4"
          style={{ height: MODAL_HEADER_HEIGHT }}
        >
          <View className="flex-row items-center gap-2">
            <SymbolView
              name={EDGE_TARGET_ICONS[target]}
              size={12}
              tintColorClassName="accent-adaptive-sky-600-400"
              type="monochrome"
            />
            <Text accessibilityRole="header" className="font-t3-semibold text-sm text-foreground">
              {title}
            </Text>
            <Text className="text-xs tabular-nums text-adaptive-sky-600-400">
              {target === "workspaces"
                ? workspaceCount + 1
                : target === "attention"
                  ? parentRows.length
                  : shownRows.length}
            </Text>
          </View>
          <View className="flex-row items-center gap-1.5">
            <View className="mr-1.5 flex-row items-center gap-1.5">
              <CardTargetButton
                target="attention"
                selected={target === "attention"}
                label={gt`Show Attention`}
                onPress={switchTarget}
              />
              {botsEnabled ? (
                <CardTargetButton
                  target="bots"
                  selected={target === "bots"}
                  label={gt`Show Bots`}
                  onPress={switchTarget}
                />
              ) : null}
              <CardTargetButton
                target="workspaces"
                selected={target === "workspaces"}
                label={gt`Show Workspaces`}
                onPress={switchTarget}
              />
            </View>
            {shownRows.length > 0 ? (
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

        <EdgeCardPanels
          page={pull.page}
          target={target}
          attentionHeight={attentionMetrics.maxCurtainHeight - MODAL_HEADER_HEIGHT}
          botsHeight={botsMetrics.maxCurtainHeight - MODAL_HEADER_HEIGHT}
          workspacesHeight={workspacesCardHeight - MODAL_HEADER_HEIGHT}
          attention={attentionList}
          bots={botsList}
          workspaces={workspacesList}
        />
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
