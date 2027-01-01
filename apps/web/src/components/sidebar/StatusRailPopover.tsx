import {
  attentionTree,
  toggleAttentionBranch,
  resolveTideStatus,
} from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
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
import { useMyThreads } from "../../state/multiplayer";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { TIDE_TICK, TIDE_TICK_PITCH } from "@t3tools/shared/statusSizing";
import { useRouter } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronRightIcon,
  CircleDashedIcon,
  CornerDownRightIcon,
  FolderIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  type DragEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { navigateWithFileDrop } from "~/lib/navigateWithFileDrop";
import { cn, isMacPlatform } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";
import {
  resolveBotStatusDot,
  sidebarBotsThreadKey,
  selectDesktopBotThreads,
  selectDesktopActivity,
  type BotStatusDot,
} from "../../sidebarBots";
import { useBotOrderKeyOf, useSidebarBots } from "../../sidebarBotsStore";
import { usePromotingDraftThreadKeys } from "../../composerDraftStore";
import { resolveThreadLastVisitedAt, useSnoozeWakeClock } from "../Sidebar.logic";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
  useServerConfigs,
} from "../../state/entities";
import {
  extractInstantThreadPreview,
  requestThreadStatusSummaries,
  useThreadStatusSummaries,
} from "../../state/threadStatusSummary";
import { threadFamilies } from "../../state/threads";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentIdentities, useEnvironmentMachines } from "../../state/environments";
import { deriveProviderEntriesByEnvironment } from "../../providerInstances";
import { resolveThreadAvatar, useThreadAvatars } from "../../threadAvatars";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useUiStateStore } from "../../uiStateStore";
import { onDragEndInAnyWindow } from "../../threadPopoutStore";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { ThreadAvatar } from "../ThreadAvatar";
import { Dialog, DialogBackdrop, DialogPortal, DialogTitle, DialogTrigger } from "../ui/dialog";
import { DIALOG_POPUP_CLASS } from "../ui/dialog-styles";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarProviderStack } from "./SidebarThreadRow";

export const BotsDialogContext = createContext<DialogPrimitive.Handle<unknown> | null>(null);

export const STATUS_DOT_CLASS: Readonly<Record<BotStatusDot, string>> = {
  input: "bg-violet-500 dark:bg-violet-400",
  attention: "bg-warning",
  failed: "bg-error",
  working: "bg-info",
  waiting: "bg-muted-foreground",
  unread: "bg-success",
};

function WorkingDurationLabel(props: {
  environmentId: EnvironmentId;
  startedMs: number;
  waiting: boolean;
}) {
  const readShownMs = () =>
    workingDurationShownMs(
      toServerClock(props.environmentId, secondTick.getSnapshot()) - props.startedMs,
    );
  const shownMs = useSyncExternalStore(secondTick.subscribe, readShownMs, readShownMs);
  const messages = useMessages();
  return (
    <span
      className={cn(
        "shrink-0 text-xs font-medium tabular-nums",
        props.waiting ? "text-muted-foreground" : "text-info-foreground",
      )}
    >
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
  const status = resolveTideStatus(thread);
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

export function SidebarStatusDialogs({ children }: { children: ReactNode }) {
  const [botsHandle] = useState(() => DialogPrimitive.createHandle());
  const tideEnabled = useClientSettings((settings) => settings.tideEnabled);
  const botsEnabled = useClientSettings((settings) => settings.botsEnabled);
  return (
    <BotsDialogContext value={botsHandle}>
      {children}
      {tideEnabled || botsEnabled ? (
        <StatusDialogs
          botsHandle={botsHandle}
          tideEnabled={tideEnabled}
          botsEnabled={botsEnabled}
        />
      ) : null}
    </BotsDialogContext>
  );
}

function acceptImageDrag(event: DragEvent) {
  if (
    !Array.from(event.dataTransfer.items).some(
      (item) => item.kind === "file" && item.type.startsWith("image/"),
    )
  ) {
    return false;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  return true;
}

const NO_THREADS: readonly EnvironmentThreadShell[] = [];

/** Tide with the Attention dialog, and the dialog of all bots. Either can be off in Settings. */
function StatusDialogs({
  botsHandle,
  tideEnabled,
  botsEnabled,
}: {
  botsHandle: DialogPrimitive.Handle<unknown>;
  tideEnabled: boolean;
  botsEnabled: boolean;
}) {
  const gt = useGT();
  const allThreads = useMyThreads(useQuietThreadShells());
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
  const {
    threads: activeThreads,
    groups,
    ticks,
    available,
  } = selectDesktopActivity(tideEnabled ? selection : { ...selection, threads: NO_THREADS });
  const orderKeyOf = useBotOrderKeyOf();
  // Without bots there are no keys to match, so this is empty.
  const botThreads = selectDesktopBotThreads({ ...selection, botThreadKeys, orderKeyOf });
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
    if (!tideEnabled) return;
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
  }, [tideEnabled]);

  const [imageHover, setImageHover] = useState(false);
  const hoverTide = (event: DragEvent) => {
    if (acceptImageDrag(event)) setImageHover(true);
  };
  const openAttention = useEffectEvent(() => {
    setImageHover(false);
    handleAttentionChange(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the drag dwell timer on exit or drag cancellation
  useEffect(() => {
    if (!imageHover || !tideEnabled || dialog !== null) return;
    const timer = window.setTimeout(openAttention, 500);
    const unsubscribe = onDragEndInAnyWindow(() => setImageHover(false));
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [imageHover, tideEnabled, dialog]);

  const breakdown = [
    groups.input.length && gt`${{ count: groups.input.length }} need input`,
    groups.attention.length && gt`${{ count: groups.attention.length }} need attention`,
    groups.failed.length && gt`${{ count: groups.failed.length }} failed`,
    groups.working.length && gt`${{ count: groups.working.length }} running`,
    groups.waiting.length && gt`${{ count: groups.waiting.length }} waiting`,
    groups.unread.length && gt`${{ count: groups.unread.length }} unread`,
  ]
    .filter(Boolean)
    .join(" · ");
  const summary = breakdown || gt`No active threads`;
  const triggerTooltip = gt`Attention: ${{ summary }} (${{ shortcut: shortcutLabel }})`;
  const tide = (
    <SharedTooltipTrigger
      label={triggerTooltip}
      side="left"
      render={
        <DialogTrigger
          handle={attentionHandle}
          aria-label={triggerTooltip}
          data-testid="tide"
          onDragEnter={hoverTide}
          onDragOver={hoverTide}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setImageHover(false);
            }
          }}
          onDrop={(event) => {
            if (acceptImageDrag(event)) setImageHover(false);
          }}
          className={imageHover ? "bg-accent ring-1 ring-inset ring-primary/70" : undefined}
          render={
            <button
              type="button"
              // Beside the scrollbar, so its thumb stays draggable.
              className="fixed top-1/2 right-(--app-scrollbar-width) z-20 flex h-[92px] w-[18px] -translate-y-1/2 cursor-pointer items-center justify-end rounded-md pr-0.5 [--tide-edge:10px] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]"
            />
          }
        >
          <span
            aria-hidden
            className={cn(
              "relative flex items-center justify-center rounded-full",
              ticks.length === 0 && "bg-sidebar-muted-foreground/35",
            )}
            style={{ width: TIDE_TICK.thickness, height: TIDE_TICK.length }}
          >
            {ticks.map((tick, index) => (
              <span
                key={`${tick.key}:${tick.status}`}
                data-tide-tick={tick.status}
                className={cn("absolute size-full rounded-full", STATUS_DOT_CLASS[tick.status])}
                style={{ translate: `0 ${(index - (ticks.length - 1) / 2) * TIDE_TICK_PITCH}px` }}
              />
            ))}
          </span>
        </DialogTrigger>
      }
    />
  );

  return (
    <>
      {tideEnabled ? tide : null}
      {botsEnabled ? (
        <Dialog handle={botsHandle} open={botsOpen} onOpenChange={handleBotsChange}>
          <DialogPortal>
            <StatusDialogBody
              open={botsOpen}
              rows={botThreads}
              closeModal={() => handleBotsChange(false)}
            />
          </DialogPortal>
        </Dialog>
      ) : null}
      {tideEnabled ? (
        <Dialog handle={attentionHandle} open={attentionOpen} onOpenChange={handleAttentionChange}>
          <DialogPortal>
            <StatusDialogBody
              open={attentionOpen}
              rows={latchedActiveRows}
              closeModal={() => handleAttentionChange(false)}
              attention={{
                shells: threads,
                latchedActiveKeys,
                botThreadKeys,
                shortcutLabel,
                running: groups.working.length > 0,
              }}
            />
          </DialogPortal>
        </Dialog>
      ) : null}
    </>
  );
}

function ExpandedAgents({ thread, empty }: { thread: EnvironmentThreadShell; empty: boolean }) {
  useAtomMount(threadFamilies.mountAtom(thread.environmentId, thread.id, "attention"));
  const state = threadFamilyRead(
    useAtomValue(threadFamilies.familyAtom(thread.environmentId, thread.id)),
  );
  if (!empty) return null;
  const description = thread.pendingBackgroundTasks.find(
    (task) => task.kind === "subagent",
  )?.description;
  return (
    <div className="ml-6 border-l pl-3 py-2 text-xs text-muted-foreground">
      {description || (state === "pending" ? <T>Loading…</T> : <T>No recent activity</T>)}
    </div>
  );
}

function StatusDialogBody({
  open,
  rows: roots,
  closeModal,
  attention,
}: {
  open: boolean;
  rows: readonly EnvironmentThreadShell[];
  closeModal: () => void;
  attention?: {
    shells: readonly EnvironmentThreadShell[];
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
  const environmentLabelById = new Map(
    useEnvironmentIdentities().map((environment) => [environment.environmentId, environment.label]),
  );
  const environmentMachineById = useEnvironmentMachines();
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const providerEntriesByEnvironment = deriveProviderEntriesByEnvironment(
    [...useServerConfigs()].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const summariesByKey = useThreadStatusSummaries();
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const tree = attention && open ? attentionTree(roots, attention.shells, expanded) : null;
  const rows = tree?.rows ?? roots;
  const latchedKeySet = new Set(attention?.latchedActiveKeys);
  const clampedHighlight = rows.length === 0 ? -1 : Math.min(highlightedIndex, rows.length - 1);

  const isAnyVisibleLoading = rows.some((thread) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    return summariesByKey.get(key)?.loading === true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches cached + LLM summaries for visible rows while open
  useEffect(() => {
    if (!open || rows.length === 0) return;
    requestThreadStatusSummaries(rows);
  }, [open, rows]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps keyboard-highlighted row scrolled into view
  useEffect(() => {
    if (!open || clampedHighlight < 0) return;
    rowRefs.current[clampedHighlight]?.scrollIntoView({ block: "nearest" });
  }, [open, clampedHighlight]);

  const [dropKey, setDropKey] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape can end a drag without a final dragleave
  useEffect(() => {
    if (dropKey !== null) return onDragEndInAnyWindow(() => setDropKey(null));
  }, [dropKey]);

  const handleSelectRow = (thread: EnvironmentThreadShell, files?: File[]) => {
    closeModal();
    const target = scopeThreadRef(thread.environmentId, thread.id);
    const location = {
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(target),
    } as const;
    if (files) {
      void navigateWithFileDrop(router, target, files, (state) =>
        router.navigate({ ...location, state }),
      );
    } else {
      void router.navigate(location);
    }
  };

  const handleRefreshSummaries = () => {
    if (rows.length === 0) return;
    requestThreadStatusSummaries(rows, { force: true });
  };

  const handleModalKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && tree) {
      const row = rows[clampedHighlight];
      if (!row) return;
      const key = sidebarBotsThreadKey(row);
      const branch = tree.branches.get(key);
      if (branch?.count && branch.expanded !== (event.key === "ArrowRight")) {
        event.preventDefault();
        setExpanded((previous) => toggleAttentionBranch(previous, key));
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rows.length > 0) {
        modalBodyRef.current?.focus({ preventScroll: true });
        setHighlightedIndex((clampedHighlight + 1) % rows.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length > 0) {
        modalBodyRef.current?.focus({ preventScroll: true });
        setHighlightedIndex((clampedHighlight - 1 + rows.length) % rows.length);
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
                <DialogTitle size="sm">{attention ? <T>Attention</T> : <T>Bots</T>}</DialogTitle>
                <span className="text-xs text-muted-foreground tabular-nums">{roots.length}</span>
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
                <ul className="flex flex-col gap-1.5">
                  {rows.map((thread, index) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    const branch = tree?.branches.get(threadKey);
                    const isCurrentRoute = activeThreadKey === threadKey;
                    const isHighlighted = index === clampedHighlight;
                    const isBot = attention?.botThreadKeys.has(threadKey);
                    const working = isThreadWorking(thread);
                    const dot = resolveBotStatusDot(thread);
                    const waiting = dot === "waiting";
                    const isUnread = !working && hasUnseenCompletion(thread);
                    const resolvedWhileOpen =
                      !working && dot === null && (latchedKeySet.has(threadKey) || !!branch?.depth);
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
                    const subagentCount = branch?.count ?? thread.runningSubagentCount ?? 0;

                    const agentLabel =
                      subagentCount > 0
                        ? gt`${plural(
                            { count: subagentCount },
                            {
                              one: part`${{ count: subagentCount }} subagent`,
                              other: part`${{ count: subagentCount }} subagents`,
                            },
                          )}`
                        : null;
                    const summaryEntry = summariesByKey.get(threadKey);
                    const replyText = working ? null : (summaryEntry?.finalResponseSummary ?? null);
                    const summaryText =
                      replyText ??
                      summaryEntry?.recentSummary ??
                      extractInstantThreadPreview(thread);
                    const environmentLabel =
                      environmentLabelById.size > 1
                        ? environmentLabelById.get(thread.environmentId)
                        : undefined;
                    const providerEntries = providerEntriesByEnvironment.get(thread.environmentId);

                    return (
                      <li
                        key={threadKey}
                        style={{ marginInlineStart: Math.min(branch?.depth ?? 0, 4) * 20 }}
                        className={cn(branch?.depth && "border-s border-border/70 ps-1")}
                      >
                        <div
                          onMouseEnter={() => setHighlightedIndex(index)}
                          onDragOver={(event) => {
                            if (attention && acceptImageDrag(event)) setDropKey(threadKey);
                          }}
                          onDragLeave={(event) => {
                            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                              setDropKey((key) => (key === threadKey ? null : key));
                            }
                          }}
                          onDrop={(event) => {
                            if (!attention || !acceptImageDrag(event)) return;
                            setDropKey(null);
                            const images = splitTransferredFiles(event.dataTransfer).files.filter(
                              (file) => file.type.startsWith("image/"),
                            );
                            if (images.length) handleSelectRow(thread, images);
                          }}
                          className={cn(
                            "relative flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors",
                            dropKey === threadKey && "ring-1 ring-inset ring-primary/70",
                            isCurrentRoute
                              ? "bg-sidebar-row-selected/75 text-foreground"
                              : isHighlighted
                                ? "bg-accent/70 text-foreground"
                                : "text-foreground/90 hover:bg-accent/60",
                          )}
                        >
                          <button
                            type="button"
                            aria-label={displayTitle}
                            aria-current={isCurrentRoute}
                            ref={(node) => {
                              rowRefs.current[index] = node;
                            }}
                            onFocus={() => setHighlightedIndex(index)}
                            onClick={() => handleSelectRow(thread)}
                            className="absolute inset-0 z-10 cursor-pointer rounded-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                          />
                          <span className="relative mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-row-hover/60">
                            {resolvedAvatar ? (
                              <ThreadAvatar
                                avatar={resolvedAvatar.avatar}
                                environmentId={thread.environmentId}
                                threadId={thread.id}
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

                          <span className="flex min-w-0 flex-1 flex-col gap-1">
                            {/* Header row: title + badges + duration */}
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
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {subagentCount > 0 ? (
                                  branch ? (
                                    <button
                                      type="button"
                                      aria-expanded={branch.expanded}
                                      onFocus={() => setHighlightedIndex(index)}
                                      onClick={() =>
                                        setExpanded((previous) =>
                                          toggleAttentionBranch(previous, threadKey),
                                        )
                                      }
                                      className="relative z-20 flex cursor-pointer items-center gap-0.5 rounded-full border border-border/70 bg-muted/50 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground"
                                    >
                                      <ChevronRightIcon
                                        aria-hidden
                                        className={cn("size-3", branch.expanded && "rotate-90")}
                                      />
                                      {agentLabel}
                                    </button>
                                  ) : (
                                    <span className="rounded-full border border-border/70 bg-muted/50 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground tabular-nums">
                                      {agentLabel}
                                    </span>
                                  )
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
                                    waiting={waiting}
                                  />
                                ) : (
                                  <RelativeActivityLabel
                                    timestamp={resolveThreadActivityTimestamp(thread)}
                                  />
                                )}
                              </span>
                            </span>

                            <span
                              className={cn(
                                "flex h-4 min-w-0 items-center gap-1 text-xs leading-4",
                                replyText !== null || summaryEntry?.recentSummary
                                  ? "text-foreground/85"
                                  : "text-muted-foreground",
                              )}
                            >
                              {replyText !== null ? (
                                <CornerDownRightIcon
                                  aria-hidden
                                  className={cn(
                                    "size-3 shrink-0",
                                    isUnread || resolvedWhileOpen
                                      ? "text-success-foreground"
                                      : "text-muted-foreground",
                                  )}
                                />
                              ) : null}
                              <span className="min-w-0 truncate">
                                {summaryText ? (
                                  summaryText
                                ) : summaryEntry?.loading === true ? (
                                  <T>Summarizing…</T>
                                ) : (
                                  <T>No recent activity</T>
                                )}
                              </span>
                            </span>

                            <span className="flex h-4 min-w-0 items-center gap-1.5 text-secondary-label text-xs">
                              {environmentLabel ? (
                                <>
                                  <EnvironmentMachineIcon
                                    aria-hidden
                                    kind={
                                      environmentMachineById.get(thread.environmentId) ?? "server"
                                    }
                                    className="size-3.5 shrink-0 text-icon-muted"
                                  />
                                  <span
                                    className="min-w-0 truncate"
                                    dir={textDirection(environmentLabel)}
                                  >
                                    {environmentLabel}
                                  </span>
                                </>
                              ) : null}
                              {providerEntries ? (
                                <span className="ml-auto inline-flex shrink-0 items-center">
                                  <SidebarProviderStack
                                    thread={thread}
                                    providerEntryByInstanceId={providerEntries}
                                  />
                                </span>
                              ) : null}
                            </span>
                          </span>
                        </div>
                        {branch?.expanded ? (
                          <ExpandedAgents thread={thread} empty={branch.empty} />
                        ) : null}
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
