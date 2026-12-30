import type { SupervisorConnectionState } from "../connection/model.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentShellStatus } from "./environmentShells.ts";
/** How far a list from this environment can be trusted, and whether it takes changes. */
export type EnvironmentAvailability = "online" | "syncing" | "connecting" | "offline" | "ended";

/** About ten seconds, which a server that only restarts does not need. */
const FAILURES_UNTIL_OFFLINE = 3;

export function environmentAvailability(
  phase: EnvironmentConnectionPhase | undefined,
  shellStatus: EnvironmentShellStatus,
  {
    attempt,
    lastFailure,
    stage,
  }: Pick<SupervisorConnectionState, "attempt" | "lastFailure" | "stage">,
  accessEnded = false,
): EnvironmentAvailability {
  if (accessEnded) return "ended";
  switch (phase) {
    case "connected":
      return shellStatus === "live" ? "online" : "syncing";
    case "connecting":
    case "reconnecting":
      if (stage === "synchronizing") return "syncing";
      // The connection never stops trying, so a machine that is off would seem about to return.
      return attempt > FAILURES_UNTIL_OFFLINE && lastFailure?.reason !== "approval-pending"
        ? "offline"
        : "connecting";
    default:
      return "offline";
  }
}

