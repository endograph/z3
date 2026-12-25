import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { layoutBotRow } from "@t3tools/client-runtime/state/bots";
import { BOT_ROW_DOT } from "@t3tools/shared/statusSizing";
import { useGT } from "gt-react";
import { ChevronDownIcon, FolderIcon, LayoutGridIcon } from "lucide-react";
import { memo, use, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import {
  computeBotsFacepileSlotCapacity,
  DEFAULT_BOTS_FACEPILE_SLOTS,
  resolveBotStatusDot,
} from "../../sidebarBots";
import { resolveThreadAvatar, useThreadAvatars } from "../../threadAvatars";
import { ProjectFavicon } from "../ProjectFavicon";
import { ThreadAvatar } from "../ThreadAvatar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { DialogTrigger } from "../ui/dialog";
import { BotsDialogContext, STATUS_DOT_CLASS } from "./StatusRailPopover";

export const SidebarBotsHeader = memo(function SidebarBotsHeader(props: {
  collapsed: boolean;
  members: readonly EnvironmentThreadShell[];
  visibleMembers: readonly EnvironmentThreadShell[];
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  className?: string;
  onToggle: () => void;
  onSelectThread: (threadRef: ScopedThreadRef) => void;
  onContextMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
}) {
  const gt = useGT();
  const { collapsed, members, visibleMembers, projectByKey } = props;
  const threadAvatars = useThreadAvatars();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const rowRef = useRef<HTMLSpanElement | null>(null);
  const [maxFacepileSlots, setMaxFacepileSlots] = useState(DEFAULT_BOTS_FACEPILE_SLOTS);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures header width via observeResize to fit facepile slots beside the toggle, before paint because the slots set the row's height
  useLayoutEffect(() => {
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
  const { rows, visibleCount, overflowCount } = layoutBotRow(members.length, maxFacepileSlots);
  const openLabel = gt`Open Bots`;
  const overflowLabel = gt`Show ${{ overflowCount }} more in Bots`;
  const openBots = botsHandle ? (
    <SharedTooltipTrigger
      label={openLabel}
      render={
        <DialogTrigger
          handle={botsHandle}
          aria-label={openLabel}
          data-testid="sidebar-bots-open"
          className="inline-flex h-8 w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <LayoutGridIcon aria-hidden className="size-3.5" />
        </DialogTrigger>
      }
    />
  ) : null;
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
      className={cn("relative mx-0.5 list-none", rows > 1 ? "h-[76px]" : "h-10", props.className)}
    >
      <div
        data-sidebar-row="bots"
        onContextMenu={handleContextMenu}
        className="flex h-full w-full items-start rounded-md pr-1 pl-2 text-xs font-medium text-sidebar-muted-foreground"
      >
        <span
          ref={rowRef}
          data-testid="sidebar-bots-facepile"
          className="mt-[4px] mr-[4px] flex min-w-0 flex-1 flex-wrap items-center gap-[4px]"
        >
          {members.slice(0, visibleCount).map((thread) => {
            const threadRef = scopeThreadRef(thread.environmentId, thread.id);
            const threadKey = scopedThreadKey(threadRef);
            const dot = resolveBotStatusDot({
              ...thread,
              lastVisitedAt: resolveThreadLastVisitedAt(
                thread.lastVisitedAt,
                localVisits[threadKey],
              ),
            });
            const isPromoted = promotedKeys.has(threadKey);
            const resolvedAvatar = resolveThreadAvatar(
              threadAvatars,
              threadKey,
              thread.title,
              thread.source?.tags,
            );
            const label = resolvedAvatar
              ? resolvedAvatar.displayTitle.trim() || gt`Untitled`
              : thread.title.trim() || gt`Untitled`;
            const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
            return (
              <SharedTooltipTrigger
                key={threadKey}
                label={label}
                render={
                  <button
                    type="button"
                    aria-label={gt`Open ${{ label }}`}
                    onClick={() => props.onSelectThread(threadRef)}
                    className={cn(
                      "relative flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[25%] bg-sidebar transition-[transform,opacity] hover:z-10 hover:scale-105 hover:opacity-100 focus-visible:z-10 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
                      isPromoted ? "opacity-100" : "opacity-75",
                    )}
                  >
                    {resolvedAvatar ? (
                      <ThreadAvatar
                        avatar={resolvedAvatar.avatar}
                        environmentId={thread.environmentId}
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
                        className={cn(
                          "absolute right-0 bottom-0 rounded-full",
                          STATUS_DOT_CLASS[dot],
                        )}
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
          })}
          {botsHandle && overflowCount > 0 ? (
            <SharedTooltipTrigger
              label={overflowLabel}
              render={
                <DialogTrigger
                  handle={botsHandle}
                  aria-label={overflowLabel}
                  data-testid="sidebar-bots-facepile-overflow"
                  className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[25%] tabular-nums hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                >
                  +{overflowCount}
                </DialogTrigger>
              }
            />
          ) : null}
        </span>
        <span className="flex h-10 shrink-0 items-center">
          {openBots}
          {toggle}
        </span>
      </div>
    </li>
  );
});
