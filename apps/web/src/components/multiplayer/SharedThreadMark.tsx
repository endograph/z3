import { OTHERS_CAN_READ } from "@t3tools/client-runtime/state/thread-access";
import { useMessages } from "gt-react";
import { UsersIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Marks a thread other people can see: at the end of its row in lists, and in its composer. */
export function SharedThreadMark({
  label: message = OTHERS_CAN_READ,
  className,
}: {
  readonly label?: string;
  readonly className?: string | undefined;
}) {
  const label = useMessages()(message);
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          data-shared-thread-mark
          className={cn("inline-flex h-5 shrink-0 items-center", className)}
        />
      }
      side="top"
      label={label}
    >
      {/* Settled rows mute the text color of everything in them. Who can read the thread stays visible. */}
      <UsersIcon aria-hidden className="size-3.5 shrink-0 stroke-guest-foreground" />
    </SharedTooltipTrigger>
  );
}
