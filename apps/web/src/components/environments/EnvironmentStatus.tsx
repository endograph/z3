import type { EnvironmentAvailability } from "@t3tools/client-runtime/state/environment-page";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { useGT } from "gt-react";

import { connectionPhaseDotClassName, ConnectionStatusDot } from "../ConnectionStatusDot";

const DOT_PHASE: Record<EnvironmentAvailability, EnvironmentConnectionPhase> = {
  online: "connected",
  syncing: "connecting",
  connecting: "reconnecting",
  offline: "offline",
  "signed-out": "offline",
  ended: "offline",
};

export function environmentAvailabilityLabel(
  gt: ReturnType<typeof useGT>,
  availability: EnvironmentAvailability,
) {
  switch (availability) {
    case "online":
      return gt({ context: "environment status" })`Online`;
    case "syncing":
      return gt({ context: "environment status" })`Syncing`;
    case "connecting":
      return gt({ context: "environment status" })`Reconnecting`;
    case "offline":
      return gt({ context: "environment status" })`Offline`;
    case "signed-out":
      return gt({ context: "connection status" })`Signed out`;
    case "ended":
      return gt({ context: "environment status" })`Access ended`;
  }
}

/** A dot with words only where there is something to say. */
export function EnvironmentStatus({
  availability,
}: {
  readonly availability: EnvironmentAvailability;
}) {
  const gt = useGT();
  const label = environmentAvailabilityLabel(gt, availability);
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <span className={availability === "online" ? "sr-only" : undefined}>{label}</span>
      <ConnectionStatusDot dotClassName={connectionPhaseDotClassName(DOT_PHASE[availability])} />
    </span>
  );
}
