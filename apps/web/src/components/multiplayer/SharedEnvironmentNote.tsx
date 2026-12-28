import { T } from "gt-react";

/** Said wherever someone lets a person in, or is let in. */
export function SharedEnvironmentNote() {
  return (
    <p className="text-xs text-muted-foreground" data-shared-environment-note>
      <T>
        A commons is a separate machine you share with people who were invited. Everyone in it can
        see and change everything there. Each person signs in to their own coding agents. All other
        logins saved there, such as GitHub, are for everyone.
      </T>
    </p>
  );
}
