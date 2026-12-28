import type { SharedTimelineEntry } from "@t3tools/client-runtime/state/multiplayer";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { plural, part, useGT } from "gt-react";
import { CircleCheckIcon, PanelRightOpenIcon, SquareIcon } from "lucide-react";
import { use, useState } from "react";

import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "~/timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { MESSAGE_HEADING_LEVEL } from "../chat/TimelineRowParts";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { MemberAvatar } from "./MemberAvatar";

/** What another person or their agent said, in place in this person's own timeline. */
export function SharedTimelineRow({ entry }: { readonly entry: SharedTimelineEntry }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { activity, author, member } = entry;
  const isAgent = author === "agent";
  const threadRef = ctx.threadRef;
  const status =
    activity.type === "working"
      ? activity.detail
        ? gt`Working: ${{ step: activity.detail }}`
        : gt`Working`
      : activity.type === "waiting"
        ? gt`Waiting for ${{ name: member.name }}`
        : activity.type === "queued"
          ? gt`Queued`
          : activity.type === "stopped"
            ? gt`Stopped`
            : null;

  if (activity.type === "settled") {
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
      <MemberAvatar member={member} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
          <h3 className="font-medium text-foreground">
            {isAgent ? gt`${{ name: member.name }}'s agent` : member.name}
          </h3>
          {activity.type === "message" ? (
            <SharedTooltipTrigger
              render={<time dateTime={entry.createdAt} />}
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
              environmentId={threadRef.environmentId}
              threadId={entry.threadId}
              runId={entry.activeRunId}
              name={member.name}
            />
          ) : null}
          {isAgent && threadRef !== null ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => useRightPanelStore.getState().openThread(threadRef, entry.threadId)}
            >
              <PanelRightOpenIcon aria-hidden />
              {gt({ context: "verb, open another person's agent work" })`Inspect`}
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
          <p className="w-fit max-w-[80%] rounded-2xl bg-guest-surface px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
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

/** Stops this one run. Their queue, thread and agent process stay theirs. */
function StopRunButton({
  environmentId,
  threadId,
  runId,
  name,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly name: string;
}) {
  const gt = useGT();
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const canStop = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  if (!canStop) return null;
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      aria-label={gt`Stop ${{ name }}'s agent`}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const result = await interrupt({ environmentId, input: { threadId, runId } });
        // The row says that it stopped; only a failure lets them try again.
        if (result._tag === "Failure") setBusy(false);
      }}
    >
      <SquareIcon aria-hidden />
      {gt({ context: "verb, stop another person's agent" })`Stop`}
    </Button>
  );
}
