import { T } from "gt-react";

/** Said wherever someone lets a person in, or is let in. */
export function SharedEnvironmentNote() {
  return (
    <p className="text-xs text-muted-foreground" data-shared-environment-note>
      <T>
        A commons is a separate machine you share with people who were invited. Everyone in it can
        see and change everything there, and use every login saved there.
      </T>
    </p>
  );
}
