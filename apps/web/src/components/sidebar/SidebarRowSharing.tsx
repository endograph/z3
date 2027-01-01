import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SHARED_THREAD } from "@t3tools/client-runtime/state/thread-access";
import { watchingLabel, threadByline } from "@t3tools/client-runtime/state/thread-watches";
import { useIsInvited, useOtherPersonsThread } from "~/state/multiplayer";
import { threadWatches } from "~/state/threadWatches";
import { useIsMarkedShared } from "~/state/threadSharing";
import { useAtomValue } from "@effect/atom-react";
import { MemberPill } from "../multiplayer/MemberProfile";
import { SharedThreadMark } from "../multiplayer/SharedThreadMark";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { EyeIcon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import { connectionsDialog, hasConnectionsAtom } from "../../state/threadFollows";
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

export function ConnectionsButton({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const connected = useAtomValue(hasConnectionsAtom(threadRef));
  if (!connected) return null;
  return (
    <SharedTooltipTrigger
      label={gt`Connections`}
      render={
        <button
          type="button"
          aria-label={gt`Connections`}
          aria-haspopup="dialog"
          className="relative z-10 -m-0.5 shrink-0 rounded p-0.5 text-secondary-label hover:bg-accent hover:text-foreground"
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            connectionsDialog.open(threadRef);
          }}
        />
      }
    >
      <svg
        aria-hidden
        width="15"
        height="15"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth="2"
        fill="currentColor"
      >
        <path d="M12 4V9M4 18L9.4 13.5M20 18L14.6 13.5" fill="none" />
        <circle cx="12" cy="3.5" r="1.7" />
        <circle cx="4" cy="18" r="1.7" />
        <circle cx="20" cy="18" r="1.7" />
        <circle cx="12" cy="12" r="3" fill="none" />
      </svg>
    </SharedTooltipTrigger>
  );
}
