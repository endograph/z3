import type { MultiplayerMemory } from "@t3tools/client-runtime/state/multiplayer";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { writeFileAtomically } from "../../lib/atomic-file";

const file = (environmentId: EnvironmentId) => {
  const { File, Paths } = require("expo-file-system") as typeof import("expo-file-system");
  return new File(Paths.document, `multiplayer-${encodeURIComponent(environmentId)}.json`);
};

let saving = Promise.resolve();

export const multiplayerMemory: MultiplayerMemory = {
  read: (environmentId) => {
    try {
      const saved = file(environmentId);
      return saved.exists ? saved.textSync() : null;
    } catch {
      return null;
    }
  },
  // The server says all of this again once it is connected, so a failed save is not worth a report.
  write: (environmentId, value) => {
    saving = saving
      .then(async () => {
        const saved = file(environmentId);
        if (value !== null) await writeFileAtomically(saved, value);
        else if (saved.exists) saved.delete();
      })
      .catch(() => {});
  },
};
