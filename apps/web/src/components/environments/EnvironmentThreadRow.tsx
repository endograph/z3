import { useAtomValue } from "@effect/atom-react";
import { followedThreadLines } from "~/state/threads";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentPageRow } from "@t3tools/client-runtime/state/environment-page";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { Link2Icon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useProject } from "~/state/entities";
import { followThreadDialog, useThreadFollows } from "~/state/threadFollows";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";
import { WatchButton } from "../multiplayer/Watching";
import { MemberAvatar } from "../multiplayer/MemberAvatar";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  PULL_REQUEST_PAGE_ROW_CLASS,
  PULL_REQUEST_ROW_CLASS,
  PullRequestRowLines,
} from "../pullRequest/PullRequestListRow";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  FollowedThreadLines,
  resolveSidebarThreadStatus,
  ThreadTopStatusLabel,
} from "../sidebar/SidebarThreadRow";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** One thread of an environment in the shape of the app's other page lists. */
export function EnvironmentThreadRow({
  row: { lastActivityAt, member, mine, thread },
}: {
  readonly row: EnvironmentPageRow;
}) {
  const gt = useGT();
  const { environmentId } = thread;
  const threadRef = { environmentId, threadId: thread.id };
  const navigate = useNavigate();
  const links = useAtomValue(followedThreadLines(threadRef));
  const canFollow = useThreadFollows(threadRef) !== null;
  const project = useProject({ environmentId, projectId: thread.projectId });
  const localVisit = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  // Someone else's read mark says how far they have read, so theirs is never new here.
  const { status, topStatus } = resolveSidebarThreadStatus(
    thread,
    mine
      ? resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit)
      : (thread.latestRun?.completedAt ?? undefined),
    null,
    gt,
  );
  return (
    <>
      <div className="flex items-center gap-1 pe-1 [content-visibility:auto] [contain-intrinsic-block-size:56.5px]">
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(threadRef)}
          className={cn(PULL_REQUEST_ROW_CLASS, PULL_REQUEST_PAGE_ROW_CLASS, "hover:bg-accent/60")}
          data-testid="environment-thread"
          data-mine={mine}
        >
          {project === null ? null : <ProjectFavicon project={project} className="size-4" />}
          <PullRequestRowLines
            number={null}
            title={thread.title}
            status={
              topStatus === null ? null : (
                <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
              )
            }
            meta={
              <>
                {project === null ? null : (
                  <span dir="auto" className="min-w-0 truncate">
                    {project.title}
                  </span>
                )}
                {member === null ? null : (
                  <span className="flex min-w-0 items-center gap-1.5">
                    <MemberAvatar member={member} className="size-4" />
                    <span className="min-w-0 truncate">
                      {mine
                        ? gt({ context: "marks yourself in a list of people" })`You`
                        : member.name}
                    </span>
                  </span>
                )}
              </>
            }
            updatedAt={lastActivityAt}
            layout="page"
          />
        </Link>
        <WatchButton threadRef={threadRef} compact />
        {canFollow ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt`Follow ${{ title: thread.title }}`}
                onClick={() => followThreadDialog.open(threadRef)}
              />
            }
            label={<T>Follow this thread</T>}
          >
            <Link2Icon aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {links.length ? (
        <FollowedThreadLines
          lines={links}
          open={(ref) =>
            void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
          }
        />
      ) : null}
    </>
  );
}
