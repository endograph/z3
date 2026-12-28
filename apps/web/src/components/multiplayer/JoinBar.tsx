import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { EyeIcon } from "lucide-react";

import { useEnvironmentAvailability } from "~/state/environmentConversations";
import {
  ReadOnlyComposerBar,
  ReadOnlyComposerLead,
  ReadOnlyComposerStatus,
} from "../chat/ReadOnlyComposerBar";
import { environmentAvailabilityLabel } from "../environments/EnvironmentStatus";
import { Button } from "../ui/button";
import { useParticipation } from "./useParticipation";

/** Stands where the composer would in a conversation this person only reads. */
export function JoinBar({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const availability = useEnvironmentAvailability(threadRef.environmentId) ?? "offline";
  const { busy, join } = useParticipation(threadRef);
  const reachable = availability === "online";
  return (
    <ReadOnlyComposerBar
      actions={
        <Button size="sm" disabled={busy || !reachable} onClick={() => void join()}>
          {gt({ context: "verb, take part in this conversation" })`Join`}
        </Button>
      }
    >
      <ReadOnlyComposerLead>
        <EyeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium text-foreground">
          <T>Read-only</T>
        </span>
      </ReadOnlyComposerLead>
      <ReadOnlyComposerStatus>
        {reachable ? (
          <T>Join to work here with your own agent.</T>
        ) : (
          environmentAvailabilityLabel(gt, availability)
        )}
      </ReadOnlyComposerStatus>
    </ReadOnlyComposerBar>
  );
}
