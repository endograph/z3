import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { EyeIcon } from "lucide-react";

import { useEnvironmentAvailability } from "~/state/environmentPage";
import {
  ReadOnlyComposerBar,
  ReadOnlyComposerLead,
  ReadOnlyComposerStatus,
} from "../chat/ReadOnlyComposerBar";
import { environmentAvailabilityLabel } from "../environments/EnvironmentStatus";
import { Button } from "../ui/button";
import { SignInAgainButton } from "./SignInAgain";
import { WatchButton } from "./Watching";
import { StopRunButton } from "./StopRunButton";
import { useJoinThread } from "./useJoinThread";

/** Stands where the composer would in someone else's thread, which this person only reads. */
export function JoinBar({
  threadRef,
  activeRunId,
  name,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly activeRunId: RunId | null;
  readonly name: string;
}) {
  const gt = useGT();
  const availability = useEnvironmentAvailability(threadRef.environmentId) ?? "offline";
  const { busy, hasJoined, join } = useJoinThread(threadRef);
  const reachable = availability === "online";
  return (
    <ReadOnlyComposerBar
      actions={
        <>
          {reachable && activeRunId !== null ? (
            <StopRunButton
              key={activeRunId}
              threadRef={threadRef}
              runId={activeRunId}
              name={name}
              size="sm"
            />
          ) : null}
          <SignInAgainButton environmentId={threadRef.environmentId} />
          <WatchButton threadRef={threadRef} />
          <Button
            size="sm"
            disabled={busy || (!reachable && !hasJoined)}
            onClick={() => void join()}
          >
            {hasJoined
              ? gt`Open your thread`
              : gt({ context: "verb, start working beside this person" })`Join`}
          </Button>
        </>
      }
    >
      <ReadOnlyComposerLead>
        <EyeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium text-foreground">
          <T>Read-only</T>
        </span>
      </ReadOnlyComposerLead>
      <ReadOnlyComposerStatus>
        {hasJoined ? (
          <T>You work beside it in your own thread.</T>
        ) : reachable ? (
          <T>Join to work here with your own agent.</T>
        ) : (
          environmentAvailabilityLabel(gt, availability)
        )}
      </ReadOnlyComposerStatus>
    </ReadOnlyComposerBar>
  );
}
