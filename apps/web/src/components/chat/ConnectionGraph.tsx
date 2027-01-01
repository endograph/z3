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
import { useThreadShell } from "~/state/entities";
import { useEnvironmentLabel } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { cn } from "~/lib/utils";

const tones = {
  follows: "text-info-foreground",
  followedBy: "text-success-foreground",
  joined: "text-violet-600 dark:text-violet-400",
};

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
      <span className={cn("truncate text-xs font-medium", tones[kind])}>
        {label}
        {here.environmentId !== row.other.environmentId && environment ? ` · ${environment}` : null}
      </span>
      <span dir="auto" className="line-clamp-2 text-sm font-medium leading-4 wrap-anywhere">
        {shell?.title || row.title || gt`Untitled thread`}
      </span>
    </>
  );
  const base =
    "flex h-full flex-col justify-center gap-1 rounded-xl border bg-popover px-3 shadow-xs";
  return shell ? (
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
  ) : (
    <div className={cn(base, "text-muted-foreground")}>{content}</div>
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
  const title = useThreadShell(threadRef)?.title || gt`Untitled thread`;
  const compact = useMediaQuery("(max-width: 620px)");
  const layout = connectionLayout(groups, compact);
  const { width, height, nodeWidth, centerX, centerY, nodes } = layout;
  const position = (x: number, y: number) => ({
    width: `${(100 * nodeWidth) / width}%`,
    left: `${(100 * (x - nodeWidth / 2)) / width}%`,
    top: y - 34,
    height: 68,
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
        {nodes.map((node) => (
          <g key={node.key} className={tones[node.kind]}>
            <path d={node.path} opacity={0.58} />
            {node.arrows.map((transform) => (
              <path key={transform} transform={transform} d="M-3 -4 1 0 -3 4" />
            ))}
          </g>
        ))}
      </svg>
      <div
        className="absolute flex items-center justify-center rounded-xl bg-foreground px-3 text-center text-sm font-semibold text-background shadow-sm"
        style={position(centerX, centerY)}
      >
        <span dir="auto" className="line-clamp-3 leading-4 wrap-anywhere">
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
