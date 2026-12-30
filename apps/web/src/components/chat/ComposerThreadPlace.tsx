import { OTHERS_CAN_READ, OTHERS_WILL_READ } from "@t3tools/client-runtime/state/thread-access";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import type { PointerEvent } from "react";

import { useEnvironmentLabel, useEnvironmentMachine } from "~/state/environments";
import { useMultiplayer } from "~/state/multiplayer";
import { useThreadPeople } from "~/state/threadSharing";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { SharedThreadMark } from "../multiplayer/SharedThreadMark";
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

interface SharedMarkProps {
  readonly threadRef: ScopedThreadRef;
  readonly className?: string | undefined;
}

/** Reminds whoever writes in the composer that others can read the thread. */
export function ComposerSharedMark({
  isDraft,
  ...props
}: SharedMarkProps & { readonly isDraft: boolean }) {
  return isDraft ? <DraftSharedMark {...props} /> : <OpenThreadSharedMark {...props} />;
}

function OpenThreadSharedMark({ threadRef, className }: SharedMarkProps) {
  const { commons, people } = useThreadPeople(threadRef);
  if (commons === null && people.length === 0) return null;
  return <SharedThreadMark label={OTHERS_CAN_READ} className={className} />;
}

// A draft has no details to load, and nobody can be let into it yet.
function DraftSharedMark({ threadRef, className }: SharedMarkProps) {
  if (useMultiplayer(threadRef.environmentId) === null) return null;
  return <SharedThreadMark label={OTHERS_WILL_READ} className={className} />;
}
