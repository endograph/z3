import { OTHERS_CAN_READ, OTHERS_WILL_READ } from "@t3tools/client-runtime/state/thread-access";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { UsersIcon } from "lucide-react";
import type { PointerEvent } from "react";

import { useEnvironmentLabel, useEnvironmentMachine } from "~/state/environments";
import { useMultiplayer } from "~/state/multiplayer";
import { useThreadPeople } from "~/state/threadSharing";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { shareThreadDialog } from "../multiplayer/shareThreadDialogState";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// Losing focus collapses the phone composer, which would move the button from under the finger.
const keepComposerFocus = (event: PointerEvent) => event.preventDefault();

/** Directly left of Send: whether others can read the thread, then the environment it runs in. */
export function ComposerThreadPlace(props: {
  readonly threadRef: ScopedThreadRef;
  readonly isDraft: boolean;
}) {
  const { environmentId } = props.threadRef;
  return (
    <span className="flex shrink-0 items-center">
      {props.isDraft ? (
        <DraftSharedIcon environmentId={environmentId} />
      ) : (
        <SharedButton threadRef={props.threadRef} />
      )}
      <EnvironmentButton environmentId={environmentId} />
    </span>
  );
}

function SharedButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const m = useMessages();
  const { commons, people } = useThreadPeople(threadRef);
  if (commons === null && people.length === 0) return null;
  const label = m(OTHERS_CAN_READ);
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={label}
          aria-haspopup="dialog"
          onPointerDown={keepComposerFocus}
          onClick={() => shareThreadDialog.open(threadRef)}
        />
      }
    >
      <UsersIcon aria-hidden className="text-guest-foreground" />
    </SharedTooltipTrigger>
  );
}

function DraftSharedIcon({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  if (useMultiplayer(environmentId) === null) return null;
  const label = m(OTHERS_WILL_READ);
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <span
          role="img"
          aria-label={label}
          className="inline-flex size-7 items-center justify-center sm:size-6"
        />
      }
    >
      <UsersIcon aria-hidden className="size-4 text-guest-foreground sm:size-3.5" />
    </SharedTooltipTrigger>
  );
}

function EnvironmentButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const environment = useEnvironmentLabel(environmentId);
  const machine = useEnvironmentMachine(environmentId);
  if (environment === null) return null;
  return (
    <SharedTooltipTrigger
      label={environment}
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`View environment ${{ environment }}`}
          onPointerDown={keepComposerFocus}
          render={<Link to="/environments/$environmentId" params={{ environmentId }} />}
        />
      }
    >
      <EnvironmentMachineIcon aria-hidden kind={machine} />
    </SharedTooltipTrigger>
  );
}
