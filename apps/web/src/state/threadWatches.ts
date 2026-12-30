import { createThreadWatches } from "@t3tools/client-runtime/state/thread-watches";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { environmentThreadShells, multiplayerEnvironment } from "./threads";

const key = "t3code:thread-watches:v1";
export const threadWatches = createThreadWatches({
  read: () => window.localStorage.getItem(key),
  subscribe: (refresh) => {
    if (typeof window === "undefined") return () => {};
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) refresh();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  },
  write: (json) => window.localStorage.setItem(key, json),
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  peopleAtom: multiplayerEnvironment.peopleAtom,
  watchSync: multiplayerEnvironment.watchSync,
  watchedThreadShellAtom: environmentThreadShells.watchedThreadShellAtom,
});

export const readWatching = (ref: ScopedThreadRef) =>
  appAtomRegistry.get(threadWatches.status(ref));
export const changeWatch = (ref: ScopedThreadRef, action: "watch" | "unwatch") =>
  appAtomRegistry.set(threadWatches.status(ref), action);
