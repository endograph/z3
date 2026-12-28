import type { MultiplayerMemory } from "@t3tools/client-runtime/state/multiplayer";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

const storageKey = (environmentId: EnvironmentId) => `t3code:multiplayer:v1:${environmentId}`;

/** Storage can be full or off. The server says all of this again once it is connected. */
const attempt = <A>(use: () => A): A | null => {
  try {
    return use();
  } catch {
    return null;
  }
};

export const multiplayerMemory: MultiplayerMemory = {
  read: (environmentId) => attempt(() => window.localStorage.getItem(storageKey(environmentId))),
  write: (environmentId, value) =>
    void attempt(() =>
      value === null
        ? window.localStorage.removeItem(storageKey(environmentId))
        : window.localStorage.setItem(storageKey(environmentId), value),
    ),
};
