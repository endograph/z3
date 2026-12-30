import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { watchHint, watchLabel } from "@t3tools/client-runtime/state/thread-watches";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, EyeIcon, EyeOffIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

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

