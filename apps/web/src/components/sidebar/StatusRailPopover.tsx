import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
  workingDurationShownMs,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { asLaunchingThread, isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { TIDE_TICK, TIDE_TICK_PITCH } from "@t3tools/shared/statusSizing";
import { useRouter } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CircleDashedIcon,
  CornerDownRightIcon,
  FolderIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { cn, isMacPlatform } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";
import {
  resolveBotStatusDot,
  sidebarBotsThreadKey,
  selectDesktopBotThreads,
  selectDesktopActivity,
  type BotStatusDot,
} from "../../sidebarBots";
import { useSidebarBots } from "../../sidebarBotsStore";
import { usePromotingDraftThreadKeys } from "../../composerDraftStore";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
} from "../../state/entities";
import {
  extractInstantThreadPreview,
  refreshLiveWorkingActivities,
  requestThreadStatusSummaries,
  useThreadStatusSummaries,
} from "../../state/threadStatusSummary";
import { resolveThreadAvatar, useThreadAvatars } from "../../threadAvatars";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useUiStateStore } from "../../uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { ThreadAvatar } from "../ThreadAvatar";
import { Dialog, DialogBackdrop, DialogPortal, DialogTitle, DialogTrigger } from "../ui/dialog";
import { DIALOG_POPUP_CLASS } from "../ui/dialog-styles";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const BotsDialogContext = createContext<DialogPrimitive.Handle<unknown> | null>(null);

const LIVE_ACTIVITY_POLL_MS = 3_000;

export const STATUS_DOT_CLASS: Readonly<Record<BotStatusDot, string>> = {
  input: "bg-violet-500 dark:bg-violet-400",
  attention: "bg-warning",
  failed: "bg-error",
  working: "bg-info",
  unread: "bg-success",
};

function WorkingDurationLabel(props: { environmentId: EnvironmentId; startedMs: number }) {
  const readShownMs = () =>
    workingDurationShownMs(
      toServerClock(props.environmentId, secondTick.getSnapshot()) - props.startedMs,
    );
  const shownMs = useSyncExternalStore(secondTick.subscribe, readShownMs, readShownMs);
  const messages = useMessages();
  return (
    <span className="shrink-0 text-xs font-medium text-info-foreground tabular-nums">
      {formatWorkingDurationLabel(shownMs, messages)}
    </span>
  );
}

function RelativeActivityLabel(props: { timestamp: string | null }) {
  const nowMinute = useNowMinute();
  const messages = useMessages();
  if (props.timestamp === null) return null;
  const label = formatRelativeTimeLabel(
    props.timestamp,
    messages,
    Date.parse(`${nowMinute}:00.000Z`),
  );
  if (!label) return null;
  return <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{label}</span>;
}

function resolveStatusBadge(
  thread: EnvironmentThreadShell,
  resolvedWhileOpen: boolean,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly className: string } | null {
  const status = resolveThreadListRowStatus(thread);
  if (status === "input" || status === "action") {
    return {
      label: status === "action" ? gt`Needs you` : gt`Needs input`,
      className: "border-violet-500/30 bg-violet-500/12 text-violet-700 dark:text-violet-300",
    };
  }
  if (status === "approval") {
    return {
      label: gt`Approval`,
      className: "border-warning/30 bg-warning/12 text-warning-foreground",
    };
  }
  if (status === "request") {
    return {
      label: gt`Request`,
      className: "border-warning/30 bg-warning/12 text-warning-foreground",
    };
  }
  if (status === "limited") {
    return {
      label: gt`Limited`,
      className: "border-warning/30 bg-warning/12 text-warning-foreground",
    };
  }
  if (status === "failed") {
    return {
      label: gt`Failed`,
      className: "border-error/30 bg-error/12 text-error-foreground",
    };
  }
  if (status === "preparing") {
    return {
      label: gt`Setting up`,
      className: "border-info/30 bg-info/12 text-info-foreground",
    };
  }
  if (status === "working") {
    return {
      label: gt`Working`,
      className: "border-info/30 bg-info/12 text-info-foreground",
    };
  }
  if (status === "waiting") {
    return {
      label: gt`Waiting`,
      className: "border-border bg-muted/60 text-muted-foreground",
    };
  }
  const dot = resolveBotStatusDot(thread);
  if (dot === "unread") {
    return {
      label: gt`Unread`,
      className: "border-success/30 bg-success/12 text-success-foreground",
    };
  }
  if (resolvedWhileOpen) {
    return {
      label: gt`Done`,
      className: "border-success/30 bg-success/12 text-success-foreground",
    };
  }
  return null;
}

/**
 * Where Tide goes: on the title bar, in line with the thread's title. Render it last in the sidebar
 * wrapper, since Electron applies drag regions in document order and Tide must cut a hole in the
 * title bar's; index.css orders it right after the sidebar, so it follows the sidebar's edge.
 */
export function TideSlot({ slotRef }: { slotRef: (slot: HTMLElement | null) => void }) {
  return (
    <div data-tide-slot="" className="pointer-events-none relative z-40 w-0 shrink-0">
      <div
        ref={slotRef}
        className={cn(
          "absolute top-0 left-0 [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
          isElectron ? "pl-3 sm:pl-5" : "pl-(--workspace-gutter-start)",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
      />
    </div>
  );
}

export function SidebarStatusDialogs({
  tideSlot,
  children,
}: {
  tideSlot: HTMLElement | null;
  children: ReactNode;
}) {
  const gt = useGT();
  const allThreads = useQuietThreadShells();
  const serverConfigs = useServerConfigEnvironmentIds();
  const { botThreadKeys } = useSidebarBots();
  const delegatedUnderParent = useDelegatedUnderParent();
  const excludedIds = useUiStateStore((state) => state.sidebarExcludedEnvironmentIds);
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const launching = new Set(usePromotingDraftThreadKeys());
  const threads = allThreads
    .filter((thread) => !excludedIds.includes(thread.environmentId))
    .map((thread) => {
      const key = sidebarBotsThreadKey(thread);
      const shell = launching.has(key) ? asLaunchingThread(thread) : thread;
      const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisits[key]);
      return lastVisitedAt === undefined || lastVisitedAt === thread.lastVisitedAt
        ? shell
        : { ...shell, lastVisitedAt };
    });
  const wakeClock = useSnoozeWakeClock(threads);
  const minute = useNowMinute();
  const now = new Date(Math.max(wakeClock, Date.parse(`${minute}:00.000Z`))).toISOString();
  const selection = { threads, serverConfigs, now, delegatedUnderParent };
  const { threads: activeThreads, groups, ticks, available } = selectDesktopActivity(selection);
  const botThreads = selectDesktopBotThreads({ ...selection, botThreadKeys });
  const [botsHandle] = useState(() => DialogPrimitive.createHandle());
  const [attentionHandle] = useState(() => DialogPrimitive.createHandle());
  const [dialog, setDialog] = useState<"bots" | "attention" | null>(null);
  const [latchedActiveKeys, setLatchedActiveKeys] = useState<readonly string[]>([]);
  const attentionOpen = dialog === "attention";
  const botsOpen = dialog === "bots";
  const latchedActiveRows: EnvironmentThreadShell[] = [];
  if (attentionOpen && latchedActiveKeys.length > 0) {
    const seen = new Set<string>();
    for (const key of latchedActiveKeys) {
      const live = available.get(key);
      if (live) {
        latchedActiveRows.push(live);
        seen.add(key);
      }
    }
    for (const thread of activeThreads) {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      if (!seen.has(key)) {
        latchedActiveRows.push(thread);
        seen.add(key);
      }
    }
  } else {
    latchedActiveRows.push(...activeThreads);
  }

  const shortcutLabel = isMacPlatform(navigator.platform) ? "⌘/" : "Ctrl+/";

  const handleAttentionChange = (nextOpen: boolean) => {
    setLatchedActiveKeys(nextOpen ? activeThreads.map(sidebarBotsThreadKey) : []);
    setDialog(nextOpen ? "attention" : null);
  };
  const handleBotsChange = (nextOpen: boolean) => setDialog(nextOpen ? "bots" : null);
  const toggleAttention = useEffectEvent(() => {
    if (!botsOpen) handleAttentionChange(!attentionOpen);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- global Cmd+/ (Ctrl+/) shortcut toggling the Attention modal
  useEffect(() => {
    const isMac = isMacPlatform(navigator.platform);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]")
      ) {
        return;
      }
      const modPressed = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!modPressed || event.altKey || event.shiftKey || event.code !== "Slash") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggleAttention();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  const breakdown = [
    groups.input.length && gt`${{ count: groups.input.length }} need input`,
    groups.attention.length && gt`${{ count: groups.attention.length }} need attention`,
    groups.failed.length && gt`${{ count: groups.failed.length }} failed`,
    groups.working.length && gt`${{ count: groups.working.length }} running`,
    groups.unread.length && gt`${{ count: groups.unread.length }} unread`,
  ]
    .filter(Boolean)
    .join(" · ");
  const summary = breakdown || gt`No active threads`;
  const triggerTooltip = gt`Attention: ${{ summary }} (${{ shortcut: shortcutLabel }})`;
  const tide = (
    <SharedTooltipTrigger
      label={triggerTooltip}
      side="bottom"
      render={
        <DialogTrigger
          handle={attentionHandle}
          aria-label={triggerTooltip}
          data-testid="tide"
          className="pointer-events-auto -ml-2 flex h-[14px] cursor-pointer items-center rounded-b-md px-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]"
        >
          <span
            aria-hidden
            className={cn(
              "relative block rounded-full",
              ticks.length === 0 && "bg-sidebar-muted-foreground/35",
            )}
            style={{
              width: Math.max(1, ticks.length) * TIDE_TICK_PITCH - TIDE_TICK.gap,
              height: TIDE_TICK.thickness,
            }}
          >
            {ticks.map((tick, index) => (
              <span
                key={`${tick.key}:${tick.status}`}
                data-tide-tick={tick.status}
                className={cn(
                  "absolute top-0 left-0 h-full rounded-full",
                  STATUS_DOT_CLASS[tick.status],
                )}
                style={{ width: TIDE_TICK.length, translate: `${index * TIDE_TICK_PITCH}px 0` }}
              />
            ))}
          </span>
        </DialogTrigger>
      }
    />
  );

  return (
    <BotsDialogContext value={botsHandle}>
      {children}
      {tideSlot ? createPortal(tide, tideSlot) : null}
      <Dialog handle={botsHandle} open={botsOpen} onOpenChange={handleBotsChange}>
        <DialogPortal>
          <StatusDialogBody
            open={botsOpen}
            rows={botThreads}
            closeModal={() => handleBotsChange(false)}
          />
        </DialogPortal>
      </Dialog>
      <Dialog handle={attentionHandle} open={attentionOpen} onOpenChange={handleAttentionChange}>
        <DialogPortal>
          <StatusDialogBody
            open={attentionOpen}
            rows={latchedActiveRows}
            closeModal={() => handleAttentionChange(false)}
            attention={{
              latchedActiveKeys,
              botThreadKeys,
              shortcutLabel,
              running: groups.working.length > 0,
            }}
          />
        </DialogPortal>
      </Dialog>
    </BotsDialogContext>
  );
}

function StatusDialogBody({
  open,
  rows,
  closeModal,
  attention,
}: {
  open: boolean;
  rows: readonly EnvironmentThreadShell[];
  closeModal: () => void;
  attention?: {
    latchedActiveKeys: readonly string[];
    botThreadKeys: ReadonlySet<string>;
    shortcutLabel: string;
    running: boolean;
  };
}) {
  const gt = useGT();
  const router = useRouter();
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  const threadAvatars = useThreadAvatars();
  const projects = useProjects();
  const routeThreadRef = useThreadRouteRef();
  const activeThreadKey = routeThreadRef === null ? null : scopedThreadKey(routeThreadRef);
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const summariesByKey = useThreadStatusSummaries();
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const latchedKeySet = new Set(attention?.latchedActiveKeys);
  const clampedHighlight = rows.length === 0 ? -1 : Math.min(highlightedIndex, rows.length - 1);

  const isAnyVisibleLoading = rows.some((thread) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    return summariesByKey.get(key)?.loading === true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers two-phase cached summary + live activity fetches for visible rows while open
  useEffect(() => {
    if (!open || rows.length === 0) return;
    requestThreadStatusSummaries(rows);
  }, [open, rows]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls zero-LLM live currentActivity for working threads while modal is open
  useEffect(() => {
    if (!open) return;
    const workingVisible = rows.filter(isThreadWorking);
    if (workingVisible.length === 0) return;
    const timer = window.setInterval(() => {
      refreshLiveWorkingActivities(workingVisible);
    }, LIVE_ACTIVITY_POLL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [open, rows]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps keyboard-highlighted row scrolled into view
  useEffect(() => {
    if (!open || clampedHighlight < 0) return;
    rowRefs.current[clampedHighlight]?.scrollIntoView({ block: "nearest" });
  }, [open, clampedHighlight]);

  const handleSelectRow = (thread: EnvironmentThreadShell) => {
    closeModal();
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  };

  const handleRefreshSummaries = () => {
    if (rows.length === 0) return;
    requestThreadStatusSummaries(rows, { force: true });
  };

  const handleModalKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rows.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % rows.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + rows.length) % rows.length);
      }
      return;
    }
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      (event.key === "r" || event.key === "R")
    ) {
      event.preventDefault();
      handleRefreshSummaries();
      return;
    }
    if (event.key === "Enter" && event.target === event.currentTarget && clampedHighlight >= 0) {
      const target = rows[clampedHighlight];
      if (!target) return;
      event.preventDefault();
      handleSelectRow(target);
    }
  };

  return (
    <>
      <DialogBackdrop />
      <DialogPrimitive.Viewport
        data-slot="status-rail-viewport"
        className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center px-4 [-webkit-app-region:no-drag]"
        style={
          {
            paddingTop: `max(12dvh, ${nativeTitlebarHeight + 16}px)`,
            paddingBottom: "12dvh",
          } as CSSProperties
        }
      >
        <DialogPrimitive.Popup
          initialFocus={modalBodyRef}
          data-slot="dialog-popup"
          className={cn(
            DIALOG_POPUP_CLASS,
            "pointer-events-auto max-h-full max-w-xl overflow-hidden text-popover-foreground",
          )}
        >
          <div
            ref={modalBodyRef}
            tabIndex={-1}
            onKeyDown={handleModalKeyDown}
            data-testid={attention ? "attention-dialog" : "bots-dialog"}
            className="flex min-h-0 flex-1 flex-col outline-none"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                {attention ? (
                  <CircleDashedIcon
                    aria-hidden
                    className={cn("size-4 shrink-0", attention.running && "text-info-foreground")}
                  />
                ) : null}
                <DialogTitle className="text-sm font-medium">
                  {attention ? <T>Attention</T> : <T>Bots</T>}
                </DialogTitle>
                <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {rows.length > 0 ? (
                  <SharedTooltipTrigger
                    label={gt`Refresh status summaries (R)`}
                    side="bottom"
                    render={
                      <button
                        type="button"
                        aria-label={gt`Refresh status summaries`}
                        data-testid="status-rail-refresh"
                        onClick={handleRefreshSummaries}
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                      >
                        <RefreshCwIcon
                          aria-hidden
                          className={cn("size-3.5", isAnyVisibleLoading && "animate-spin")}
                        />
                      </button>
                    }
                  />
                ) : null}
                {attention ? <Kbd aria-hidden>{attention.shortcutLabel}</Kbd> : null}
                <button
                  type="button"
                  aria-label={gt`Close`}
                  onClick={closeModal}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                >
                  <XIcon aria-hidden className="size-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {rows.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-muted-foreground">
                  {attention ? <T>No active threads</T> : <T>No bots pinned</T>}
                </div>
              ) : (
                <ul role="listbox" className="flex flex-col gap-1.5">
                  {rows.map((thread, index) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    const isCurrentRoute = activeThreadKey === threadKey;
                    const isHighlighted = index === clampedHighlight;
                    const isBot = attention?.botThreadKeys.has(threadKey);
                    const working = isThreadWorking(thread);
                    const dot = resolveBotStatusDot(thread);
                    const isUnread = !working && hasUnseenCompletion(thread);
                    const resolvedWhileOpen =
                      !working && dot === null && latchedKeySet.has(threadKey);
                    const statusBadge = resolveStatusBadge(thread, resolvedWhileOpen, gt);
                    const resolvedAvatar = resolveThreadAvatar(
                      threadAvatars,
                      threadKey,
                      thread.title,
                      thread.source?.tags,
                    );
                    const displayTitle = resolvedAvatar
                      ? resolvedAvatar.displayTitle.trim() || gt`Untitled`
                      : thread.title.trim() || gt`Untitled`;
                    const project =
                      projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
                    const startedAt = working ? resolveThreadWorkingStartedAt(thread) : null;
                    const startedMs = startedAt !== null ? Date.parse(startedAt) : Number.NaN;
                    const subagentCount = thread.runningSubagentCount ?? 0;

                    const summaryEntry = summariesByKey.get(threadKey);
                    const instantPreview = extractInstantThreadPreview(thread);
                    const recentText = summaryEntry?.recentSummary ?? instantPreview;
                    const hasAiRecent = Boolean(summaryEntry?.recentSummary);
                    const liveActivityText = summaryEntry?.currentActivity ?? gt`Working…`;
                    const completedResponseText = !working
                      ? (summaryEntry?.finalResponseSummary ?? null)
                      : null;
                    const isSummarizing = summaryEntry?.loading === true;
                    const waitingForResponseSummary =
                      !working &&
                      completedResponseText === null &&
                      (isSummarizing ||
                        (summaryEntry === undefined &&
                          Boolean(thread.source.latestVisibleMessage)));

                    return (
                      <li key={threadKey} role="option" aria-selected={isCurrentRoute}>
                        <button
                          ref={(node) => {
                            rowRefs.current[index] = node;
                          }}
                          type="button"
                          onMouseEnter={() => setHighlightedIndex(index)}
                          onClick={() => handleSelectRow(thread)}
                          className={cn(
                            "flex w-full cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
                            isCurrentRoute
                              ? "bg-sidebar-row-selected/75 text-foreground"
                              : isHighlighted
                                ? "bg-accent/70 text-foreground"
                                : "text-foreground/90 hover:bg-accent/60",
                          )}
                        >
                          <span className="relative mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-row-hover/60">
                            {resolvedAvatar ? (
                              <ThreadAvatar
                                avatar={resolvedAvatar.avatar}
                                environmentId={thread.environmentId}
                                project={null}
                                showProjectBadge={false}
                                className="size-4.5"
                                iconClassName="size-4.5"
                              />
                            ) : project ? (
                              <ProjectFavicon project={project} className="size-4.5" />
                            ) : (
                              <FolderIcon className="size-4.5 text-muted-foreground" />
                            )}
                            {dot !== null ? (
                              <span
                                aria-hidden
                                className={cn(
                                  "pointer-events-none absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-popover",
                                  STATUS_DOT_CLASS[dot],
                                )}
                              />
                            ) : null}
                          </span>

                          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                            {/* Header row: title + project + badges + duration */}
                            <span className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span className="min-w-0 truncate text-sm font-medium">
                                  {displayTitle}
                                </span>
                                {isBot ? (
                                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
                                    <T>Bot</T>
                                  </span>
                                ) : null}
                                {project ? (
                                  <span className="shrink-0 truncate text-xs text-muted-foreground">
                                    · {project.title}
                                  </span>
                                ) : null}
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {subagentCount > 0 ? (
                                  <span className="rounded-full border border-border/70 bg-muted/50 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground tabular-nums">
                                    {gt`${plural(
                                      { count: subagentCount },
                                      {
                                        one: part`${{ count: subagentCount }} subagent`,
                                        other: part`${{ count: subagentCount }} subagents`,
                                      },
                                    )}`}
                                  </span>
                                ) : null}
                                {statusBadge ? (
                                  <span
                                    className={cn(
                                      "rounded-full border px-1.5 py-0.5 text-3xs font-medium",
                                      statusBadge.className,
                                    )}
                                  >
                                    <Var>{statusBadge.label}</Var>
                                  </span>
                                ) : null}
                                {working && !Number.isNaN(startedMs) ? (
                                  <WorkingDurationLabel
                                    environmentId={thread.environmentId}
                                    startedMs={startedMs}
                                  />
                                ) : (
                                  <RelativeActivityLabel
                                    timestamp={resolveThreadActivityTimestamp(thread)}
                                  />
                                )}
                              </span>
                            </span>

                            {/* Row 1: Terse 1-line recent work summary (no icon) */}
                            <span
                              className={cn(
                                "block h-4 min-w-0 truncate text-xs leading-4",
                                recentText && hasAiRecent
                                  ? "text-foreground/85"
                                  : "text-muted-foreground",
                              )}
                            >
                              {recentText ? (
                                recentText
                              ) : isSummarizing ? (
                                <T>Summarizing…</T>
                              ) : (
                                <T>No recent activity</T>
                              )}
                            </span>

                            {/* Row 2: Always-rendered 1-line status strip (live activity while working, final response when done) */}
                            {working ? (
                              <span
                                data-testid="status-rail-current-activity"
                                className="flex h-6.5 min-w-0 items-center gap-1.5 rounded-md border border-info/20 bg-info/8 px-2 text-xs font-medium text-info-foreground"
                              >
                                <CircleDashedIcon
                                  aria-hidden
                                  className="size-3 shrink-0 opacity-85"
                                />
                                <span className="min-w-0 flex-1 truncate">{liveActivityText}</span>
                              </span>
                            ) : (
                              <span
                                data-testid="status-rail-final-response"
                                className="flex h-6.5 min-w-0 items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 text-xs"
                              >
                                <CornerDownRightIcon
                                  aria-hidden
                                  className={cn(
                                    "size-3 shrink-0",
                                    completedResponseText && (isUnread || resolvedWhileOpen)
                                      ? "text-success-foreground"
                                      : "text-muted-foreground",
                                  )}
                                />
                                <span
                                  className={cn(
                                    "min-w-0 flex-1 truncate",
                                    completedResponseText
                                      ? "text-foreground/80"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {completedResponseText ? (
                                    completedResponseText
                                  ) : waitingForResponseSummary ? (
                                    <T>Summarizing…</T>
                                  ) : (
                                    <T>No reply yet</T>
                                  )}
                                </span>
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/70 bg-muted/25 px-3.5 py-2 text-2xs text-muted-foreground">
              <span className="flex items-center gap-2">
                <T>Arrow keys to navigate</T>
                <span aria-hidden>·</span>
                <T>R to refresh</T>
              </span>
              <span>
                <T>Enter to open</T>
              </span>
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </>
  );
}
