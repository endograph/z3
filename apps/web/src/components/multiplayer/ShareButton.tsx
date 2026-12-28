import { openedCount } from "@t3tools/client-runtime/state/thread-access";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT } from "gt-react";
import { UsersIcon } from "lucide-react";

import { useThreadPeople } from "~/state/threadSharing";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { shareThreadDialog } from "./shareThreadDialogState";

/** Beside the title of a shared thread: how many people can open it, and who. */
export function ShareButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { commons, people } = useThreadPeople(threadRef);
  if (commons === null && people.length === 0) return null;
  const count = openedCount(people, commons?.people.me);
  const label =
    count === 0
      ? gt`Nobody else can open this thread yet`
      : gt`${plural(
          { count },
          {
            one: part`${{ count }} other person can open this thread`,
            other: part`${{ count }} other people can open this thread`,
          },
        )}`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="micro"
          variant="ghost-muted"
          aria-label={label}
          aria-haspopup="dialog"
          onClick={() => shareThreadDialog.open(threadRef)}
        />
      }
    >
      <UsersIcon aria-hidden />
      {count === 0 ? null : <span className="tabular-nums">{count}</span>}
    </SharedTooltipTrigger>
  );
}
