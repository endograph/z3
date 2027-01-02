import { COMMONS_JOIN_NOTE, COMMONS_NOTE } from "@t3tools/client-runtime/member-join";
import { useMessages } from "gt-react";

import { cn } from "~/lib/utils";

/** Who can do what in a commons, for someone in it or, with `joining`, about to be. */
export function SharedEnvironmentNote({ joining = false }: { readonly joining?: boolean }) {
  const m = useMessages();
  return (
    <p
      className={cn("text-sm", joining ? "text-foreground" : "text-muted-foreground")}
      data-shared-environment-note
    >
      {m(joining ? COMMONS_JOIN_NOTE : COMMONS_NOTE)}
    </p>
  );
}
