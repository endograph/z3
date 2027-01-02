import {
  followedThreadLabel,
  type FollowedThreadLine,
} from "@t3tools/client-runtime/state/follows";
import { SHARED_THREAD } from "@t3tools/client-runtime/state/thread-access";
import { watchingLabel, threadByline } from "@t3tools/client-runtime/state/thread-watches";
import { useIsInvited, useOtherPersonsThread } from "~/state/multiplayer";
import { threadWatches } from "~/state/threadWatches";
import { useIsMarkedShared } from "~/state/threadSharing";
import { useAtomValue } from "@effect/atom-react";
import { MemberPill } from "../multiplayer/MemberProfile";
import { SharedThreadMark } from "../multiplayer/SharedThreadMark";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { EyeIcon, Link2Icon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import { followedThreadLines } from "../../state/threads";
import type { SidebarThreadSummary } from "../../types";
import { useThreadAvatar } from "../../threadAvatars";

export function WatchIndicator() {
  return <EyeIcon aria-hidden className="size-3.5 shrink-0 text-secondary-label" />;
}

export function useRowIdentity(
  thread: SidebarThreadSummary,
  threadRef: ScopedThreadRef,
  preview = false,
) {
  const messages = useMessages();
  const watch = useAtomValue(threadWatches.indicator(threadRef));
  const owner = useOtherPersonsThread(threadRef);
  const byline = threadByline(
    owner,
    useIsInvited(threadRef.environmentId),
    watch,
    messages(msg("Read only")),
  );
  const pill = owner?.name.trim() ? (
    <MemberPill
      member={{ environmentId: threadRef.environmentId, memberId: owner.id }}
      name={owner.name}
      unread={watch === "unread"}
    />
  ) : null;
  const isShared = useIsMarkedShared(preview ? null : threadRef);
  const resolvedAvatar = useThreadAvatar(
    scopedThreadKey(threadRef),
    thread.title,
    thread.source?.tags,
  );
  const displayTitle =
    (pill ? "" : byline.prefix) + (resolvedAvatar ? resolvedAvatar.displayTitle : thread.title);
  const accessibleTitle =
    (byline.watching ? messages(watchingLabel) + ", " : "") +
    (isShared ? messages(SHARED_THREAD) + ", " : "") +
    byline.prefix +
    thread.title;
  return {
    ...byline,
    pill,
    resolvedAvatar,
    displayTitle,
    accessibleTitle,
    sharedMark: isShared ? <SharedThreadMark /> : null,
  };
}

export function FollowedThreadLines({
  lines,
  open,
}: {
  lines: readonly FollowedThreadLine[];
  open: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  return (
    <div role="group" aria-label={gt`Followed threads`}>
      {lines.map((line) => {
        const target = line.thread;
        return (
          <button
            key={line.key}
            type="button"
            disabled={!target}
            className="flex h-6 w-full items-center gap-1.5 rounded-md ps-7 pe-2 text-start text-xs text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground disabled:opacity-60"
            onClick={() => target && open(scopeThreadRef(target.environmentId, target.id))}
          >
            <Link2Icon className="size-3.5 shrink-0" aria-hidden />
            <span dir="auto" className="truncate">
              {followedThreadLabel(line, gt`Untitled thread`)}
            </span>
            {target ? (
              <FollowedThreadSharedMark
                threadRef={scopeThreadRef(target.environmentId, target.id)}
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function FollowedThreadSharedMark({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return useIsMarkedShared(threadRef) ? <SharedThreadMark className="ms-auto" /> : null;
}

export function useFollowedRows(
  threadRef: ScopedThreadRef | null,
  onThreadActivate: (ref: ScopedThreadRef) => void,
) {
  const links = useAtomValue(followedThreadLines(threadRef));
  const linkedRows = links.length ? (
    <FollowedThreadLines lines={links} open={onThreadActivate} />
  ) : null;

  return { linkedRows, linkCount: links.length };
}
