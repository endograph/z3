import { T } from "gt-react";

/** Said wherever someone lets a person in, or is let in. */
export function SharedEnvironmentNote() {
  return (
    <p className="text-xs text-muted-foreground" data-shared-environment-note>
      <T>
        Everyone in a shared environment can see and change everything there, and could reach each
        other's logins.
      </T>
    </p>
  );
}
