import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import type { PointerEvent } from "react";

import { useEnvironmentLabel, useEnvironmentMachine } from "~/state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";

// Losing focus collapses the phone composer, which would move the button from under the finger.
const keepComposerFocus = (event: PointerEvent) => event.preventDefault();

/** The environment the composer's thread runs in, left of the model. It opens the environment. */
export function ComposerEnvironmentButton({
  environmentId,
  size,
}: {
  readonly environmentId: EnvironmentId;
  readonly size: ComposerControlSize;
}) {
  const environment = useEnvironmentLabel(environmentId);
  const machine = useEnvironmentMachine(environmentId);
  if (environment === null) return null;
  return (
    <SharedTooltipTrigger
      label={environment}
      render={
        <ComposerControl
          size={size}
          aria-label={environment}
          data-resting-controls-environment
          // The open phone composer needs the room for the model's full name.
          className={size === "sm" ? "max-sm:hidden" : undefined}
          onPointerDown={keepComposerFocus}
          render={<Link to="/environments/$environmentId" params={{ environmentId }} />}
        />
      }
    >
      <EnvironmentMachineIcon kind={machine} className="mx-0!" />
    </SharedTooltipTrigger>
  );
}
