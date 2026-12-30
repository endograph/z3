import { OTHERS_CAN_READ, threadSharingSummary } from "@t3tools/client-runtime/state/thread-access";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { UsersIcon } from "lucide-react";

import { useThreadPeople } from "../../state/threadSharing";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { shareThreadDialog } from "./shareThreadDialogState";

/** Title bar mark of a thread others can read. Opens who they are. */
export function SharedThreadButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const m = useMessages();
  const { commons, people } = useThreadPeople(threadRef);
  const sharing = threadSharingSummary(false, people, commons, m);
  if (sharing === null) return null;
  const label = m(OTHERS_CAN_READ);
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={sharing.description ?? label}
      render={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-description={sharing.description}
          aria-haspopup="dialog"
          onClick={() => shareThreadDialog.open(threadRef)}
        />
      }
    >
      <UsersIcon aria-hidden className="size-4 stroke-guest-foreground opacity-100" />
    </SharedTooltipTrigger>
  );
}
