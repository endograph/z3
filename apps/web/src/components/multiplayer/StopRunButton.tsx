import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { SquareIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";

/** Stops this one run. Their queue, thread and agent process stay theirs. */
export function StopRunButton({
  threadRef: { environmentId, threadId },
  runId,
  name,
  size = "xs",
}: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
  /** Whose agent it is; null for this person's own. */
  readonly name: string | null;
  readonly size?: "xs" | "sm";
}) {
  const gt = useGT();
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const canStop = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  if (!canStop) return null;
  return (
    <Button
      size={size}
      variant="ghost-muted"
      aria-label={name === null ? gt`Stop the agent` : gt`Stop ${{ name }}'s agent`}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const result = await interrupt({ environmentId, input: { threadId, runId } });
        // The thread says that it stopped; only a failure lets them try again.
        if (result._tag === "Failure") setBusy(false);
      }}
    >
      <SquareIcon aria-hidden />
      {gt({ context: "verb, stop another person's agent" })`Stop`}
    </Button>
  );
}
