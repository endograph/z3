import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { layoutBotRow } from "@t3tools/client-runtime/state/bots";
import { BOT_ROW_DOT } from "@t3tools/shared/statusSizing";
import { CSS } from "@dnd-kit/utilities";
import { useGT } from "gt-react";
import { ChevronDownIcon, FolderIcon } from "lucide-react";
import { memo, use, useEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import {
  computeBotsFacepileSlotCapacity,
  DEFAULT_BOTS_FACEPILE_SLOTS,
  resolveBotStatusDot,
} from "../../sidebarBots";
import { useThreadAvatar } from "../../threadAvatars";
import { ProjectFavicon } from "../ProjectFavicon";
import { ThreadAvatar } from "../ThreadAvatar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { DialogTrigger } from "../ui/dialog";
import { BotSortContext, type MoveBot, useSortableBot } from "./SidebarBotSorting";
import { BotsDialogContext, STATUS_DOT_CLASS } from "./StatusRailPopover";

export const SidebarBotsHeader = memo(function SidebarBotsHeader(props: {
  collapsed: boolean;
  members: readonly EnvironmentThreadShell[];
  visibleMembers: readonly EnvironmentThreadShell[];
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  className?: string;
  onToggle: () => void;
  onSelectThread: (threadRef: ScopedThreadRef) => void;
  onMove: MoveBot;
  onContextMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
}) {
  const gt = useGT();
  const { collapsed, members, visibleMembers, projectByKey } = props;
  const [arranging, setArranging] = useState(false);
  const rowRef = useRef<HTMLSpanElement | null>(null);
  const [maxFacepileSlots, setMaxFacepileSlots] = useState(DEFAULT_BOTS_FACEPILE_SLOTS);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures header width via observeResize to fit facepile slots beside the toggle
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const update = () => {
      setMaxFacepileSlots(computeBotsFacepileSlotCapacity(row.clientWidth));
    };
    update();
    return observeResize(row, update);
  }, []);

  const handleContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    props.onContextMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };

  const botsHandle = use(BotsDialogContext);
  const { visibleCount, overflowCount } = layoutBotRow(members.length, maxFacepileSlots);
  const overflowLabel = gt`Show ${{ overflowCount }} more in Bots`;
  const toggle = (
    <button
      type="button"
      data-testid="sidebar-bots-toggle"
      aria-expanded={!collapsed}
      aria-label={collapsed ? gt`Expand Bots` : gt`Collapse Bots`}
      onClick={props.onToggle}
      className="inline-flex h-full w-5 shrink-0 cursor-pointer items-center justify-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
      />
    </button>
  );

  const promotedKeys = new Set(
    visibleMembers.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    ),
  );
  return (
    <li
      data-testid="sidebar-bots-header"
      className={cn("relative mx-0.5 h-10 list-none", props.className)}
    >
      <BotSortContext
        layout="faces"
        threadKeys={members.map((thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        )}
        autoScroll={false}
        onDraggingChange={setArranging}
        onMove={props.onMove}
      >
        <div
          data-sidebar-row="bots"
          onContextMenu={handleContextMenu}
          className="flex h-10 w-full items-center rounded-md pr-1 pl-2 text-xs font-medium text-sidebar-muted-foreground"
        >
          {/* Measured, so it keeps its width while the faces float. */}
          <span
            ref={rowRef}
            data-testid="sidebar-bots-facepile"
            className="mr-[4px] flex min-w-0 flex-1 items-center gap-1"
          >
            {/* Dragging a face turns the row into a grid of every bot, floating over the list. The
              faces keep their elements and places, so the drag goes on undisturbed. */}
            <span
              data-testid={arranging ? "sidebar-bots-grid" : undefined}
              className={cn(
                "flex items-center gap-1",
                arranging
                  ? "absolute inset-x-0 top-0 z-30 flex-wrap rounded-md bg-sidebar py-1 pr-1 pl-2 shadow-lg ring-1 ring-sidebar-border"
                  : "min-w-0",
              )}
            >
              {(arranging ? members : members.slice(0, visibleCount)).map((thread) => {
                const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
                return (
                  <BotFace
                    key={threadKey}
                    thread={thread}
                    threadKey={threadKey}
                    project={
                      projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                    }
                    isPromoted={promotedKeys.has(threadKey)}
                    arranging={arranging}
                    onSelectThread={props.onSelectThread}
                  />
                );
              })}
            </span>
            {botsHandle && overflowCount > 0 && !arranging ? (
              <SharedTooltipTrigger
                label={overflowLabel}
                render={
                  <DialogTrigger
                    handle={botsHandle}
                    aria-label={overflowLabel}
                    data-testid="sidebar-bots-facepile-overflow"
                    render={
                      <button
                        type="button"
                        className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[25%] tabular-nums hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                      />
                    }
                  >
                    +{overflowCount}
                  </DialogTrigger>
                }
              />
            ) : null}
          </span>
          {toggle}
        </div>
      </BotSortContext>
    </li>
  );
});

function BotFace(props: {
  thread: EnvironmentThreadShell;
  threadKey: string;
  project: EnvironmentProject | null;
  isPromoted: boolean;
  arranging: boolean;
  onSelectThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { thread, threadKey, project, arranging } = props;
  const localVisit = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortableBot(threadKey);
  const dot = resolveBotStatusDot({
    ...thread,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit),
  });
  const resolvedAvatar = useThreadAvatar(threadKey, thread.title, thread.source?.tags);
  const label =
    (resolvedAvatar ? resolvedAvatar.displayTitle : thread.title).trim() || gt`Untitled`;
  return (
    <SharedTooltipTrigger
      label={label}
      disabled={arranging}
      render={
        <button
          ref={setNodeRef}
          type="button"
          aria-label={gt`Open ${{ label }}`}
          onClick={() => props.onSelectThread(scopeThreadRef(thread.environmentId, thread.id))}
          {...listeners}
          style={{ transform: CSS.Translate.toString(transform), transition }}
          className={cn(
            "relative flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[25%] bg-sidebar transition-[transform,opacity] focus-visible:z-10 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            !arranging && "hover:z-10 hover:scale-105 hover:opacity-100",
            isDragging && "z-20 shadow-lg",
            props.isPromoted || arranging ? "opacity-100" : "opacity-75",
          )}
        >
          {resolvedAvatar ? (
            <ThreadAvatar
              avatar={resolvedAvatar.avatar}
              environmentId={thread.environmentId}
              threadId={thread.id}
              project={null}
              showProjectBadge={false}
              className="size-[32px]"
              iconClassName="size-[32px]"
            />
          ) : project ? (
            <ProjectFavicon project={project} className="size-[32px]" />
          ) : (
            <FolderIcon className="size-[32px] text-sidebar-muted-foreground" />
          )}
          {dot ? (
            <span
              aria-hidden
              className={cn("absolute right-0 bottom-0 rounded-full", STATUS_DOT_CLASS[dot])}
              style={{
                width: BOT_ROW_DOT.size,
                height: BOT_ROW_DOT.size,
                boxShadow: `0 0 0 ${BOT_ROW_DOT.ring}px var(--sidebar)`,
              }}
            />
          ) : null}
        </button>
      }
    />
  );
}
