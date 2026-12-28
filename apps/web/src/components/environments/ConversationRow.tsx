import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentConversation } from "@t3tools/client-runtime/state/conversations";
import type { MemberId } from "@t3tools/contracts/multiplayer";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useProject } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";
import { MemberAvatar } from "../multiplayer/MemberAvatar";
import { useParticipation } from "../multiplayer/useParticipation";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  PULL_REQUEST_PAGE_ROW_CLASS,
  PULL_REQUEST_ROW_CLASS,
  PullRequestRowLines,
} from "../pullRequest/PullRequestListRow";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { resolveSidebarThreadStatus, ThreadTopStatusLabel } from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const SHOWN_PEOPLE = 4;

/** One conversation of an environment in the shape of the app's other page lists. */
export function ConversationRow({
  conversation,
  me,
  reachable,
}: {
  readonly conversation: EnvironmentConversation;
  /** Null in a personal environment. */
  readonly me: MemberId | null;
  readonly reachable: boolean;
}) {
  const gt = useGT();
  const { people, statusThread, thread } = conversation;
  const { environmentId } = thread;
  const threadRef = { environmentId, threadId: conversation.threadId };
  const project = useProject({ environmentId, projectId: thread.projectId });
  const localVisit = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  // Only this person's own thread can be new to them; the others say how far someone else has read.
  const isOwn = conversation.joined && statusThread.id === conversation.threadId;
  const { status, topStatus } = resolveSidebarThreadStatus(
    statusThread,
    isOwn
      ? resolveThreadLastVisitedAt(statusThread.lastVisitedAt, localVisit)
      : (statusThread.latestRun?.completedAt ?? undefined),
    null,
    gt,
  );
  const { busy, join } = useParticipation(threadRef);
  const names = people.map(({ id, name }) =>
    id === me ? gt({ context: "marks yourself in a list of people" })`You` : name,
  );
  return (
    <div className="flex items-center rounded-md [content-visibility:auto] [contain-intrinsic-block-size:56.5px] hover:bg-accent/60">
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(threadRef)}
        className={cn(PULL_REQUEST_ROW_CLASS, PULL_REQUEST_PAGE_ROW_CLASS)}
        data-testid="environment-conversation"
        data-joined={conversation.joined}
      >
        {project === null ? null : <ProjectFavicon project={project} className="size-4" />}
        <PullRequestRowLines
          number={null}
          title={thread.title}
          status={
            topStatus === null ? null : (
              <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={statusThread} />
            )
          }
          meta={
            <>
              {project === null ? null : (
                <span dir="auto" className="min-w-0 truncate">
                  {project.title}
                </span>
              )}
              {people.length === 0 ? null : (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="flex shrink-0 -space-x-1">
                    {people.slice(0, SHOWN_PEOPLE).map((person) => (
                      <MemberAvatar key={person.id} member={person} className="size-4" />
                    ))}
                  </span>
                  <span className="min-w-0 truncate">{names.join(", ")}</span>
                </span>
              )}
            </>
          }
          updatedAt={conversation.lastActivityAt}
          layout="page"
        />
      </Link>
      {me === null ? null : (
        <span className="flex w-20 shrink-0 justify-end pe-3">
          {conversation.joined ? (
            <Badge variant="secondary">
              <CheckIcon aria-hidden />
              {gt({ context: "this person takes part in the conversation" })`Joined`}
            </Badge>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !reachable}
              aria-label={gt`Join ${{ title: thread.title }}`}
              onClick={() => void join()}
            >
              {gt({ context: "verb, take part in this conversation" })`Join`}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}
