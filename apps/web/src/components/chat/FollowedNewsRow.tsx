import {
  followedItemLine,
  type FollowedNewsItem,
  followedMessageCount,
  followedNewsByThread,
  followedNewsSummary,
  followedRowsShown,
  type FollowedThreadNews,
  followedThreadName,
} from "@t3tools/client-runtime/state/followed-news";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { part, plural, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, EyeIcon, PanelRightOpenIcon } from "lucide-react";
import { use, useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentLabel } from "~/state/environments";
import { textDirection } from "~/textDirection";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { StopRunButton } from "../multiplayer/StopRunButton";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

const FOCUS_RING =
  "rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

/** News of followed threads as one quiet line, which unfolds to what was said there. */
export function FollowedNewsRow({
  row,
}: {
  readonly row: Extract<TimelineRow, { kind: "followed-news" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();
  const { parts, status, needsYou } = followedNewsSummary(
    row.news,
    (at) => formatDayAwareTimestamp(at, ctx.timestampFormat),
    m,
  );
  const text = parts.join(" · ");
  return (
    <div data-followed-news={row.expanded ? "open" : "folded"}>
      <button
        type="button"
        aria-expanded={row.expanded}
        onClick={() => ctx.onToggleWorkGroup(row.id, row.id)}
        className={cn(
          "flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 px-0.5 text-start text-sm text-secondary-label hover:text-foreground",
          FOCUS_RING,
        )}
      >
        <span className="flex size-6 shrink-0 items-center justify-center text-icon-muted">
          <EyeIcon aria-hidden className="size-4" />
        </span>
        <span className="min-w-0 truncate" dir={textDirection(text)}>
          {text}
        </span>
        {status === null ? null : (
          <span
            className={cn("max-w-1/2 shrink-0 truncate", needsYou && "font-medium text-foreground")}
          >
            {`· ${status}`}
          </span>
        )}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "ms-auto size-3.5 shrink-0 text-icon-muted",
            row.expanded ? "rotate-90" : "rtl:rotate-180",
          )}
        />
      </button>
      {row.expanded ? <UnfoldedNews row={row} /> : null}
    </div>
  );
}

function UnfoldedNews({ row }: { readonly row: Extract<TimelineRow, { kind: "followed-news" }> }) {
  const { threads, replies } = followedNewsByThread(row.news);
  return (
    <div className="ms-3 mt-1 flex flex-col gap-3 border-s border-border ps-4 text-sm">
      {threads.map((thread) => (
        <ThreadNews
          key={thread.key}
          rowId={row.id}
          news={thread}
          showsName={threads.length > 1 || replies.length > 0}
        />
      ))}
      {replies.length > 0 ? <NewsItems rowId={row.id} items={replies} /> : null}
    </div>
  );
}

function ThreadNews({
  rowId,
  news: { thread, items, messages },
  showsName,
}: {
  readonly rowId: string;
  readonly news: FollowedThreadNews;
  readonly showsName: boolean;
}) {
  const { threadRef } = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const label = useEnvironmentLabel(thread.environmentId);
  const elsewhere =
    threadRef !== null && threadRef.environmentId !== thread.environmentId ? label : null;
  const running = items.findLast((item) => item.author !== "here" && item.activeRunId !== null);
  const title = thread.title;
  return (
    <section>
      {showsName || elsewhere !== null ? (
        <h3 className="truncate text-xs text-muted-foreground" dir={textDirection(title)}>
          {[
            followedThreadName(thread),
            ...(elsewhere === null ? [] : [elsewhere]),
            ...(messages > 0 ? [followedMessageCount(messages, m)] : []),
          ].join(" · ")}
        </h3>
      ) : null}
      <NewsItems rowId={rowId} items={items} />
      {threadRef === null ? null : (
        <div className="-ms-2 flex min-w-0 items-center">
          <Button
            size="xs"
            variant="ghost-muted"
            className="min-w-0 shrink"
            onClick={() => {
              const panel = useRightPanelStore.getState();
              if (thread.environmentId === threadRef.environmentId) {
                panel.openThread(threadRef, thread.threadId);
              } else {
                panel.openLinkedThread(threadRef, {
                  viaEnvironmentId: threadRef.environmentId,
                  environmentId: thread.environmentId,
                  threadId: thread.threadId,
                  label: label ?? "",
                  title,
                });
              }
            }}
          >
            <PanelRightOpenIcon aria-hidden />
            <span className="truncate">{gt`Open ${{ title }} beside this thread`}</span>
          </Button>
          {running !== undefined && running.author !== "here" && running.activeRunId !== null ? (
            <StopRunButton
              key={running.activeRunId}
              threadRef={thread}
              runId={running.activeRunId}
              name={thread.member?.name ?? null}
            />
          ) : null}
        </div>
      )}
    </section>
  );
}

function NewsItems({
  rowId,
  items,
}: {
  readonly rowId: string;
  readonly items: ReadonlyArray<FollowedNewsItem>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [showsAll, setShowsAll] = useState(false);
  const { first, hidden, last } = followedRowsShown(items, showsAll);
  return (
    <>
      {first.map((item) => (
        <NewsItem key={item.id} rowId={rowId} item={item} />
      ))}
      {hidden > 0 ? (
        <Button
          size="xs"
          variant="ghost-muted"
          className="-ms-2"
          onClick={() => {
            ctx.onToggleWorkEntry(rowId);
            setShowsAll(true);
          }}
        >
          {gt`${plural(
            { count: hidden },
            {
              one: part`Show ${{ count: hidden }} more`,
              other: part`Show ${{ count: hidden }} more`,
            },
          )}`}
        </Button>
      ) : null}
      {last.map((item) => (
        <NewsItem key={item.id} rowId={rowId} item={item} />
      ))}
    </>
  );
}

function NewsItem({ rowId, item }: { readonly rowId: string; readonly item: FollowedNewsItem }) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { author, line } = followedItemLine(item, m);
  const isLive = item.author !== "here" && item.activeRunId !== null;
  return (
    <div>
      <button
        type="button"
        aria-expanded={item.text === "" ? undefined : expanded}
        disabled={item.text === ""}
        onClick={() => {
          ctx.onToggleWorkEntry(rowId);
          setExpanded(!expanded);
        }}
        className={cn(
          "flex min-h-7 w-full min-w-0 items-center gap-2 text-start enabled:cursor-pointer",
          FOCUS_RING,
        )}
      >
        <span className="w-16 shrink-0 truncate text-muted-foreground">{author}</span>
        <span
          className={cn("min-w-0 flex-1 truncate", expanded ? "invisible" : "text-foreground/90")}
          dir={textDirection(line)}
        >
          {line}
        </span>
        {isLive ? null : (
          <time
            dateTime={item.createdAt}
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
          >
            {formatDayAwareTimestamp(item.createdAt, ctx.timestampFormat)}
          </time>
        )}
      </button>
      {expanded && item.text !== "" ? (
        item.author === "person" ? (
          <p
            className="pb-2 leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
            dir={textDirection(item.text)}
          >
            {item.text}
          </p>
        ) : (
          <div className="pb-2">
            <ChatMarkdown
              text={item.text}
              cwd={ctx.markdownCwd}
              threadRef={ctx.threadRef ?? undefined}
              lineBreaks={shouldPreserveAssistantLineBreaks(item.text)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onImageExpand={ctx.onImageExpand}
            />
          </div>
        )
      ) : null}
    </div>
  );
}
