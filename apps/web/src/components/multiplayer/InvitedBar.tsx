import { confirmByText } from "@t3tools/client-runtime/email-rule";
import { ACCESS_ENDED } from "@t3tools/client-runtime/state/thread-access";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { EyeIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentAvailability } from "~/state/environmentPage";
import { useLinkAsMember, useOwnLinkSource } from "~/state/memberLinks";
import { useThreadAccessEnded } from "~/state/multiplayer";
import { followThreadDialog, useFollowEnvironments } from "~/state/threadFollows";
import {
  ReadOnlyComposerBar,
  ReadOnlyComposerLead,
  ReadOnlyComposerStatus,
} from "../chat/ReadOnlyComposerBar";
import { environmentAvailabilityLabel } from "../environments/EnvironmentStatus";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ConfirmEmailButton, HeldEmailButton, useConfirmEmailBy } from "./EmailRule";
import { WatchButton } from "./Watching";

/** Stands where the composer would in a thread this person was invited to. */
export function InvitedBar({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const ended = useThreadAccessEnded(threadRef);
  const availability = useEnvironmentAvailability(threadRef.environmentId) ?? "offline";
  const confirmBy = useConfirmEmailBy(threadRef.environmentId);
  const isDue = availability === "online" && confirmBy !== undefined;
  return (
    <ReadOnlyComposerBar
      actions={
        ended ? null : (
          <>
            {isDue ? (
              <ConfirmEmailButton environmentId={threadRef.environmentId} />
            ) : (
              <HeldEmailButton environmentId={threadRef.environmentId} />
            )}
            <WatchButton threadRef={threadRef} />
            {availability === "online" ? <FollowFromOwnButton threadRef={threadRef} /> : null}
          </>
        )
      }
    >
      <ReadOnlyComposerLead>
        <EyeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium text-foreground">
          {ended ? m(ACCESS_ENDED) : <T>Shared with you</T>}
        </span>
      </ReadOnlyComposerLead>
      {ended ? null : isDue ? (
        // Whole, as it ends with the time.
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {confirmByText(confirmBy, m)}
        </span>
      ) : (
        <ReadOnlyComposerStatus>
          {availability === "online" ? (
            <T>You can read this thread, not write in it.</T>
          ) : (
            environmentAvailabilityLabel(gt, availability)
          )}
        </ReadOnlyComposerStatus>
      )}
    </ReadOnlyComposerBar>
  );
}

/** Links this person's own environment first, where nothing links it to this one yet. */
function FollowFromOwnButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const source = useOwnLinkSource();
  const linkAsMember = useLinkAsMember();
  const isLinked = useFollowEnvironments(threadRef, "followed").length > 0;
  const [busy, setBusy] = useState(false);
  if (!isLinked && source === null) return null;
  const follow = async () => {
    if (!isLinked && source !== null) {
      setBusy(true);
      const outcome = await linkAsMember(
        { source, access: "read-only", replaces: false },
        threadRef.environmentId,
      );
      setBusy(false);
      if (outcome.kind === "failed") {
        toastManager.add({
          type: "error",
          title: gt`Could not link ${{ environment: source.label }}`,
          description: outcome.reason,
        });
        return;
      }
    }
    followThreadDialog.open(threadRef);
  };
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={() => void follow()}>
      <span className="@max-[760px]/composer-surface:hidden">
        <T>Follow with one of my threads…</T>
      </span>
      <span className="@min-[760px]/composer-surface:hidden">
        <T context="verb, short label of a button">Follow…</T>
      </span>
    </Button>
  );
}
