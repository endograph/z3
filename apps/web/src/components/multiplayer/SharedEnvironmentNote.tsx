import { COMMONS_NOTE } from "@t3tools/client-runtime/member-join";
import { useMessages } from "gt-react";

/** Said wherever someone lets a person in, or is let in. */
export function SharedEnvironmentNote() {
  const m = useMessages();
  return (
    <p className="text-xs text-muted-foreground" data-shared-environment-note>
      {m(COMMONS_NOTE)}
    </p>
  );
}
