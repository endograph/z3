import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useUiStateStore } from "~/uiStateStore";
import { useNowMinute } from "~/hooks/useNowMinute";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  resolveSidebarThreadStatus,
  SidebarProviderStack,
  TopStatusIcon,
} from "../sidebar/SidebarThreadRow";
import { ProjectFavicon } from "../ProjectFavicon";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { useAtomValue } from "@effect/atom-react";
import { neighborhoodAtom } from "~/state/threadFollows";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  connectionLayout,
  type ConnectionKind,
  type FollowRow,
  type groupConnections,
} from "@t3tools/client-runtime/state/follows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useThreadShell, useQuietThreadShell, useProject } from "~/state/entities";
import { useEnvironmentLabel, useEnvironmentMachine } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { cn } from "~/lib/utils";

const tones = {
  follows: "text-info-foreground",
  followedBy: "text-success-foreground",
  joined: "text-violet-600 dark:text-violet-400",
};

function ThreadContext({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const { environmentId, projectId } = thread;
  const project = useProject({ environmentId, projectId });
  const entries = useAtomValue(sidebarProviderEntriesAtom, (byId) => byId.get(environmentId));
  const machine = useEnvironmentMachine(environmentId);
  const environment = useEnvironmentLabel(environmentId);
  const key = scopedThreadKey({ environmentId, threadId: thread.id });
  const localVisit = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const now = useNowMinute();
  const { topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit),
    threadWokeAt(thread, { now: now + ":00Z" }),
    gt,
  );
  return (
    <span className="flex h-4 min-w-0 items-center gap-1 text-xs max-sm:text-2xs">
      {project ? <ProjectFavicon project={project} className="size-3.5 shrink-0" /> : null}
      {entries ? (
        <SidebarProviderStack thread={thread} providerEntryByInstanceId={entries} small />
      ) : null}
      <EnvironmentMachineIcon
        aria-label={environment ?? undefined}
        kind={machine}
        className="size-3.5 shrink-0 text-icon-muted"
      />
      {topStatus ? (
        <span
          className={cn(
            "ms-auto inline-flex min-w-0 items-center gap-0.5 font-medium",
            topStatus.className,
          )}
        >
          <TopStatusIcon icon={topStatus.icon} className="max-sm:size-3" />
          <span className="truncate">{topStatus.label}</span>
        </span>
      ) : null}
    </span>
  );
}

function Neighbor({
  row,
  kind,
  here,
  close,
}: {
  row: FollowRow;
  kind: ConnectionKind;
  here: ScopedThreadRef;
  close: () => void;
}) {
  const gt = useGT();
  const shell = useThreadShell(row.other);
  const environment = useEnvironmentLabel(row.other.environmentId) ?? row.environment;
  const label =
    kind === "joined"
      ? gt`Joined`
      : kind === "follows"
        ? gt({ context: "heading above the threads this thread follows" })`Follows`
        : gt({ context: "heading above the threads that follow this one" })`Followed by`;
  const content = (
    <>
      <span className="sr-only">{label} </span>
      {shell ? <ThreadContext thread={shell} /> : null}
      <span dir="auto" className="line-clamp-2 text-sm font-medium leading-4 wrap-anywhere">
        {shell?.title || row.title || gt`Untitled thread`}
      </span>
    </>
  );
  const base =
    "flex h-full flex-col pt-1.5 gap-1 text-start rounded-xl border bg-popover px-2 shadow-xs";
  if (!shell) return <div className={cn(base, "text-muted-foreground")}>{content}</div>;
  const link = (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(row.other)}
      onClick={close}
      className={cn(
        base,
        "hover:border-foreground/40 hover:bg-accent focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {content}
    </Link>
  );
  return here.environmentId !== row.other.environmentId && environment ? (
    <SharedTooltipTrigger render={link} label={environment}>
      {content}
    </SharedTooltipTrigger>
  ) : (
    link
  );
}

function Satellite({ target, close }: { target: ScopedThreadRef; close: () => void }) {
  const shell = useQuietThreadShell(target);
  const gt = useGT();
  const dot = (
    <span className="block size-2 rounded-full bg-muted-foreground group-hover:size-2.5 group-hover:bg-foreground" />
  );
  if (!shell) return dot;
  const title = shell.title || gt`Untitled thread`;
  return (
    <SharedTooltipTrigger
      label={title}
      render={
        <Link
          aria-label={title}
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(target)}
          onClick={close}
          className="group grid size-6 place-items-center rounded-full"
        />
      }
    >
      {dot}
    </SharedTooltipTrigger>
  );
}

export function ConnectionGraph({
  threadRef,
  groups,
  close,
}: {
  threadRef: ScopedThreadRef;
  groups: ReturnType<typeof groupConnections>;
  close: () => void;
}) {
  const gt = useGT();
  const nearby = useAtomValue(neighborhoodAtom(threadRef));
  const current = useThreadShell(threadRef);
  const title = current?.title || gt`Untitled thread`;
  const compact = useMediaQuery("(max-width: 620px)");
  const layout = connectionLayout(groups, compact, nearby);
  const { width, height, nodeWidth, centerX, centerY, nodes, bridges, satellites } = layout;
  const position = (x: number, y: number) => ({
    width: `${(100 * nodeWidth) / width}%`,
    left: `${(100 * (x - nodeWidth / 2)) / width}%`,
    top: y - 32,
    height: 64,
  });
  return (
    <div
      className="relative isolate rounded-xl bg-muted/30"
      style={{
        height,
        backgroundImage:
          "radial-gradient(color-mix(in srgb, currentColor 10%, transparent) 0.8px, transparent 1px)",
        backgroundSize: "16px 16px",
      }}
    >
      <svg
        aria-hidden
        className="absolute inset-0 size-full"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <g className="text-muted-foreground" strokeWidth="1.2">
          {satellites.map((dot) => (
            <g key={dot.key}>
              <path d={dot.path} opacity={0.55} />
              {dot.arrows.map((transform) => (
                <path key={transform} transform={transform} d="M-2 -2.5 0 0 -2 2.5" />
              ))}
            </g>
          ))}
        </g>
        {[...bridges, ...nodes].map((node) => (
          <g key={node.key} className={tones[node.kind]}>
            <path d={node.path} opacity={0.58} />
            {node.arrows.map((transform) => (
              <path key={transform} transform={transform} d="M-3 -4 1 0 -3 4" />
            ))}
          </g>
        ))}
      </svg>
      {satellites.map((dot) => (
        <div
          key={dot.key}
          className="absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center"
          style={{ left: `${(100 * dot.x) / width}%`, top: dot.y }}
        >
          <Satellite target={dot.ref} close={close} />
        </div>
      ))}
      <div
        className="absolute flex flex-col pt-1 gap-1 rounded-xl border-2 border-foreground bg-popover px-2 text-sm font-semibold shadow-sm"
        style={position(centerX, centerY)}
      >
        {current ? <ThreadContext thread={current} /> : null}
        <span dir="auto" className="line-clamp-2 leading-4 wrap-anywhere">
          {title}
        </span>
      </div>
      {nodes.map((node) => (
        <div className="absolute" key={node.key} style={position(node.x, node.y)}>
          <Neighbor row={node.row} kind={node.kind} here={threadRef} close={close} />
        </div>
      ))}
    </div>
  );
}
