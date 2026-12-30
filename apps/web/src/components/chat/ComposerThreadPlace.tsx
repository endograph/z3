import { OTHERS_CAN_READ, OTHERS_WILL_READ } from "@t3tools/client-runtime/state/thread-access";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { UsersIcon } from "lucide-react";
import type { PointerEvent } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentLabel, useEnvironmentMachine } from "~/state/environments";
import { useMultiplayer } from "~/state/multiplayer";
import { useThreadPeople } from "~/state/threadSharing";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// Losing focus collapses the phone composer, which would move the button from under the finger.
const keepComposerFocus = (event: PointerEvent) => event.preventDefault();

interface ThreadPlaceProps {
  readonly threadRef: ScopedThreadRef;
  readonly className?: string | undefined;
}

/**
 * The environment the composer's thread runs in, which it opens, with a badge when others can read
 * the thread.
 */
export function ComposerThreadPlace({
  isDraft,
  ...props
}: ThreadPlaceProps & { readonly isDraft: boolean }) {
  return isDraft ? <DraftPlace {...props} /> : <ThreadPlace {...props} />;
}

function ThreadPlace(props: ThreadPlaceProps) {
  const { commons, people } = useThreadPeople(props.threadRef);
  const isShared = commons !== null || people.length > 0;
  return <PlaceButton {...props} sharing={isShared ? OTHERS_CAN_READ : null} />;
}

// A draft has no details to load, and nobody can be let into it yet.
function DraftPlace(props: ThreadPlaceProps) {
  const isInCommons = useMultiplayer(props.threadRef.environmentId) !== null;
  return <PlaceButton {...props} sharing={isInCommons ? OTHERS_WILL_READ : null} />;
}

function PlaceButton({
  threadRef: { environmentId },
  className,
  sharing,
}: ThreadPlaceProps & { readonly sharing: string | null }) {
  const m = useMessages();
  const environment = useEnvironmentLabel(environmentId);
  const machine = useEnvironmentMachine(environmentId);
  if (environment === null) return null;
  const label = sharing === null ? environment : `${environment} · ${m(sharing)}`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={label}
          className={className}
          onPointerDown={keepComposerFocus}
          render={<Link to="/environments/$environmentId" params={{ environmentId }} />}
        />
      }
    >
      <span aria-hidden className="relative size-4.5">
        <EnvironmentMachineIcon
          kind={machine}
          className={cn(
            "mx-0! size-4.5",
            // Cut out under the badge: the composer is glass, so no patch color would match it.
            sharing !== null &&
              "mask-circle mask-radial-from-transparent mask-radial-from-2 mask-radial-to-black mask-radial-to-2.25 mask-radial-at-bottom-right rtl:mask-radial-at-bottom-left",
          )}
        />
        {sharing === null ? null : (
          <span className="absolute -end-1.5 -bottom-[5px] grid size-3.5 place-items-center">
            <UsersIcon strokeWidth={2.6} className="mx-0! size-2.75 text-guest-foreground" />
          </span>
        )}
      </span>
    </SharedTooltipTrigger>
  );
}
