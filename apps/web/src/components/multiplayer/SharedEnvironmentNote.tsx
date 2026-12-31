import { COMMONS_NOTE, COMMONS_TRUST } from "@t3tools/client-runtime/member-join";
import { useMessages } from "gt-react";

/** Said wherever someone lets a person in, or is let in, which is `joining`. */
export function SharedEnvironmentNote({ joining = false }: { readonly joining?: boolean }) {
  const m = useMessages();
  return (
    <p className="text-xs text-muted-foreground" data-shared-environment-note>
      {m(COMMONS_NOTE)}
      {joining ? <span className="mt-2 block text-foreground">{m(COMMONS_TRUST)}</span> : null}
    </p>
  );
}
