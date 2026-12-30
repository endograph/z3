import { OTHERS_CAN_READ } from "@t3tools/client-runtime/state/thread-access";
import { useMessages } from "gt-react";
import { UsersIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** What a list puts directly left of the title of a thread other people can see. */
export function SharedThreadMark({ className }: { readonly className?: string }) {
  const label = useMessages()(OTHERS_CAN_READ);
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          className={cn("inline-flex h-5 shrink-0 items-center", className)}
        />
      }
      side="top"
      label={label}
    >
      {/* Settled rows mute every color in them. This one says who can read the thread, so it stays. */}
      <UsersIcon aria-hidden className="size-3.5 shrink-0 text-guest-foreground!" />
    </SharedTooltipTrigger>
  );
}
