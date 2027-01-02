import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { watchHint, watchLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, EyeIcon, EyeOffIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { sharedWithYouAtom } from "~/state/sharedWithYou";
import { changeWatch, threadWatches } from "~/state/threadWatches";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function WatchButton({
  threadRef,
  compact,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly compact?: boolean;
}) {
  const m = useMessages();
  const watching = useAtomValue(threadWatches.status(threadRef));
  if (watching === null) return null;
  const label = m(watchLabel(watching));
  const Icon = watching ? EyeOffIcon : EyeIcon;
  return (
    <SharedTooltipTrigger
      label={compact || watching ? label : m(watchHint)}
      render={
        <Button
          variant={compact ? "ghost-muted" : "outline"}
          size={compact ? "icon-sm" : "sm"}
          aria-label={label}
          onClick={() => changeWatch(threadRef, watching ? "unwatch" : "watch")}
        />
      }
    >
      {compact ? (
        <Icon aria-hidden />
      ) : (
        <>
          <span className="@max-[560px]/composer-surface:hidden">{label}</span>
          <span className="@min-[560px]/composer-surface:hidden">
            <Icon aria-hidden />
          </span>
        </>
      )}
    </SharedTooltipTrigger>
  );
}

/** The threads other people let this person into, which stand in none of their own lists. */
export function SharedWithYou({ onOpen }: { readonly onOpen: (ref: ScopedThreadRef) => void }) {
  const gt = useGT();
  const rows = useAtomValue(sharedWithYouAtom);
  const [open, setOpen] = useState(true);
  if (!rows.length) return null;
  return (
    <div className="mb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent/60"
      >
        <UsersIcon aria-hidden className="size-3.5" />
        {gt`Shared with you`}
        <ChevronRightIcon
          aria-hidden
          className={open ? "ml-auto size-3.5 rotate-90" : "ml-auto size-3.5"}
        />
      </button>
      {open
        ? rows.map(({ ref, thread, environment }) => (
            <button
              key={scopedThreadKey(ref)}
              type="button"
              onClick={() => onOpen(ref)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60"
            >
              <span className="min-w-0 flex-1">
                <span dir={textDirection(thread.title)} className="block truncate">
                  {thread.title}
                </span>
                <span dir="auto" className="block truncate text-xs text-muted-foreground">
                  {environment}
                </span>
              </span>
            </button>
          ))
        : null}
    </div>
  );
}
