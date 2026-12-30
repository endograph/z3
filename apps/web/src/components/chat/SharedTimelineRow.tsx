import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/follows";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { plural, part, useGT } from "gt-react";
import { BotIcon, CircleCheckIcon, PanelRightOpenIcon, UserIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { use } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentLabel } from "~/state/environments";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "~/timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { MemberAvatar } from "../multiplayer/MemberAvatar";
import { StopRunButton } from "../multiplayer/StopRunButton";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";
import { TimelineRowCtx } from "./timelineRowContext";

/** What was said in a followed thread, in place in this one's timeline. */
export function SharedTimelineRow({ entry }: { readonly entry: SharedTimelineEntry }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { activity, author, member } = entry;
  const isAgent = author === "agent";
  const threadRef = ctx.threadRef;
  const environment = useEnvironmentLabel(entry.environmentId);
  const status =
    activity.type === "working"
      ? activity.detail
        ? gt`Working: ${{ step: activity.detail }}`
        : gt`Working`
      : activity.type === "waiting"
        ? member === null
          ? gt`Waiting for you`
          : gt`Waiting for ${{ name: member.name }}`
        : activity.type === "queued"
          ? gt`Queued`
          : activity.type === "stopped"
            ? gt`Stopped`
            : null;

  if (activity.type === "settled" && member !== null) {
    return (
      <p
        className="flex items-center justify-center gap-1.5 px-1 py-0.5 text-xs text-muted-foreground"
        data-shared-activity="settled"
      >
        <CircleCheckIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{gt`${{ name: member.name }} settled their thread`}</span>
        <time dateTime={entry.createdAt} className="shrink-0">
          {formatDayAwareTimestamp(entry.createdAt, ctx.timestampFormat)}
        </time>
      </p>
    );
  }
  return (
    <article
      className="group/shared flex min-w-0 gap-2.5 px-1 py-0.5"
      data-shared-author={author}
      data-shared-activity={activity.type}
    >
      {member === null ? (
        <span
          aria-hidden
          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
        >
          {isAgent ? <BotIcon className="size-3" /> : <UserIcon className="size-3" />}
        </span>
      ) : (
        <MemberAvatar member={member} className="mt-0.5" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
          <h3 className="contents">
            <span className="shrink-0 font-medium text-foreground">
              {member === null
                ? isAgent
                  ? gt({ context: "author of a reply in a followed thread" })`Agent`
                  : gt({ context: "author of the user's own message" })`You`
                : isAgent
                  ? gt`${{ name: member.name }}'s agent`
                  : member.name}
            </span>
            {threadRef === null ? null : (
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(entry)}
                dir={textDirection(entry.title)}
                className="min-w-0 shrink-99 truncate hover:text-foreground hover:underline"
              >
                {entry.title}
              </Link>
            )}
            {environment === null || threadRef?.environmentId === entry.environmentId ? null : (
              <span className="min-w-0 shrink-99 truncate">{environment}</span>
            )}
          </h3>
          {activity.type === "message" ? (
            <SharedTooltipTrigger
              render={<time dateTime={entry.createdAt} className="shrink-0" />}
              label={formatChatTimestampTooltip(entry.createdAt, ctx.timestampFormat)}
            >
              {formatDayAwareTimestamp(entry.createdAt, ctx.timestampFormat)}
            </SharedTooltipTrigger>
          ) : (
            <span role="status" className="min-w-0 truncate">
              {status}
            </span>
          )}
          {threadRef !== null && entry.activeRunId !== null ? (
            <StopRunButton
              key={entry.activeRunId}
              threadRef={entry}
              runId={entry.activeRunId}
              name={member?.name ?? null}
            />
          ) : null}
          {isAgent && threadRef !== null ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                const panel = useRightPanelStore.getState();
                if (entry.environmentId === threadRef.environmentId) {
                  panel.openThread(threadRef, entry.threadId);
                } else {
                  panel.openLinkedThread(threadRef, {
                    viaEnvironmentId: threadRef.environmentId,
                    environmentId: entry.environmentId,
                    threadId: entry.threadId,
                    label: environment ?? "",
                    title: entry.title,
                  });
                }
              }}
            >
              <PanelRightOpenIcon aria-hidden />
              {gt({ context: "verb, look at the work in a followed thread" })`Inspect`}
            </Button>
          ) : null}
        </div>
        {entry.text === "" ? null : isAgent ? (
          <ChatMarkdown
            text={entry.text}
            cwd={ctx.markdownCwd}
            threadRef={ctx.threadRef ?? undefined}
            lineBreaks={shouldPreserveAssistantLineBreaks(entry.text)}
            skills={ctx.skills}
            headingLevelOffset={MESSAGE_HEADING_LEVEL}
            onImageExpand={ctx.onImageExpand}
          />
        ) : (
          <p
            className={cn(
              "w-fit max-w-[80%] rounded-2xl px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
              member === null ? "bg-muted" : "bg-guest-surface",
            )}
          >
            {entry.text}
          </p>
        )}
        {entry.attachments > 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {gt`${plural(
              { count: entry.attachments },
              {
                one: part`${{ count: entry.attachments }} attachment`,
                other: part`${{ count: entry.attachments }} attachments`,
              },
            )}`}
          </p>
        ) : null}
      </div>
    </article>
  );
}
