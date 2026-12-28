import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";

import { useMultiplayer } from "~/state/multiplayer";

/** An ordinary pairing link makes its device the owner's, so it must not be sent to anyone else. */
export function OwnDevicesNote({ environmentId }: { readonly environmentId: EnvironmentId }) {
  if (useMultiplayer(environmentId) === null) return null;
  return (
    <p className="text-xs text-warning">
      <T>
        Only for your own devices: whoever uses this link acts as you here. To let someone else in,
        add them under People.
      </T>
    </p>
  );
}
