import { memberThreadOf } from "@t3tools/client-runtime/state/multiplayer";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadFollow } from "@t3tools/contracts/threadFollows";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, Link2Icon, UnlinkIcon } from "lucide-react";
import { useState } from "react";

import { useThreadShell } from "~/state/entities";
import { useEnvironmentLabel } from "~/state/environments";
import { useMultiplayer, useOtherPersonsThread } from "~/state/multiplayer";
import { followThreadDialog, useSetFollow, useThreadFollows } from "~/state/threadFollows";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { MemberAvatar } from "../multiplayer/MemberAvatar";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Whose thread this is, what it follows and what follows it. */
export function FollowControls({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const follows = useThreadFollows(threadRef);
  const otherPerson = useOtherPersonsThread(threadRef);
  const environment = useEnvironmentLabel(threadRef.environmentId);
  const [open, setOpen] = useState(false);
  const count = follows === null ? 0 : new Set([...follows.sources, ...follows.followers]).size;
  if (otherPerson === null && count === 0) return null;
  const list = (
    label: string,
    ids: ReadonlyArray<ThreadId>,
    toFollow: (id: ThreadId) => ThreadFollow,
  ) =>
    ids.length === 0 ? null : (
      <section aria-label={label} className="flex flex-col">
        <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{label}</h3>
        <ul>
          {ids.map((id) => (
            <FollowRow
              key={id}
              threadRef={{ ...threadRef, threadId: id }}
              follow={toFollow(id)}
              onOpen={() => setOpen(false)}
            />
          ))}
        </ul>
      </section>
    );
  return (
    <div className="flex shrink-0 items-center gap-1">
      {otherPerson === null ? null : (
        <Button
          size="xs"
          variant="ghost-muted"
          render={
            <Link
              to="/environments/$environmentId"
              params={{ environmentId: threadRef.environmentId }}
            />
          }
          aria-label={gt`Back to all threads`}
        >
          <ArrowLeftIcon aria-hidden />
          <span className="max-w-32 truncate max-md:sr-only">{environment ?? gt`All threads`}</span>
        </Button>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={
                otherPerson === null
                  ? gt`Followed threads`
                  : gt`${{ name: otherPerson.name }}'s thread`
              }
            />
          }
        >
          {otherPerson === null ? null : <MemberAvatar member={otherPerson} />}
          {count === 0 ? null : (
            <>
              <Link2Icon aria-hidden />
              <span className="tabular-nums">{count}</span>
            </>
          )}
        </PopoverTrigger>
        <PopoverPopup align="end" width="md" padding="compact">
          <div className="flex flex-col gap-2">
            {otherPerson === null ? null : (
              <p className="flex items-center gap-2 px-2 py-1 text-sm">
                <MemberAvatar member={otherPerson} />
                <span className="min-w-0 truncate">
                  {gt`${{ name: otherPerson.name }}'s thread`}
                </span>
                {otherPerson.removed ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Removed</T>
                  </span>
                ) : null}
              </p>
            )}
            {follows === null ? null : (
              <>
                {list(
                  gt({ context: "heading above the threads this thread follows" })`Follows`,
                  follows.sources,
                  (id) => ({ threadId: threadRef.threadId, sourceThreadId: id }),
                )}
                {list(
                  gt({ context: "heading above the threads that follow this one" })`Followed by`,
                  follows.followers,
                  (id) => ({ threadId: id, sourceThreadId: threadRef.threadId }),
                )}
                <Button
                  size="sm"
                  variant="ghost-muted"
                  onClick={() => {
                    setOpen(false);
                    followThreadDialog.open(threadRef);
                  }}
                >
                  <T>Follow a thread…</T>
                </Button>
              </>
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

function FollowRow({
  threadRef,
  follow,
  onOpen,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly follow: ThreadFollow;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const title = useThreadShell(threadRef)?.title || gt`Untitled thread`;
  const otherPerson = useOtherPersonsThread(threadRef);
  const state = useMultiplayer(threadRef.environmentId);
  const setFollow = useSetFollow(threadRef.environmentId);
  const [busy, setBusy] = useState(false);
  // Its person decides what a thread follows.
  const canUnfollow =
    state === null || memberThreadOf(state, follow.threadId).memberId === state.people.me;
  return (
    <li className="flex items-center gap-1">
      <Button
        size="sm"
        variant="ghost"
        className="min-w-0 flex-1 justify-start"
        render={
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(threadRef)}
            onClick={onOpen}
          />
        }
      >
        {otherPerson === null ? null : <MemberAvatar member={otherPerson} />}
        <span dir={textDirection(title)} className="min-w-0 truncate">
          {title}
        </span>
        {otherPerson === null ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{otherPerson.name}</span>
        )}
      </Button>
      {canUnfollow ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={busy}
              aria-label={gt`Unfollow ${{ title }}`}
              onClick={async () => {
                setBusy(true);
                await setFollow(follow, false);
                setBusy(false);
              }}
            />
          }
          label={<T>Unfollow</T>}
        >
          <UnlinkIcon aria-hidden />
        </SharedTooltipTrigger>
      ) : null}
    </li>
  );
}
