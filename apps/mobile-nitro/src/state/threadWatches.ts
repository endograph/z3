import { createMultiplayerAtoms } from "@t3tools/client-runtime/state/multiplayer";
import { createThreadWatches } from "@t3tools/client-runtime/state/thread-watches";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { t3Platform } from "../platform/native.ts";
import { environmentSession, serverEnvironment } from "./server.ts";
import { connectedEnvironmentIdsAtom } from "./threadList.ts";
import { environmentThreadShells } from "./threads.ts";

const multiplayerEnvironment = createMultiplayerAtoms(connectionAtomRuntime);
const file = "thread-watches.json";
export const threadWatches = createThreadWatches({
  read: () => t3Platform().readCacheFileSync(file),
  write: (json) => t3Platform().writeCacheFile(file, json),
  connectedEnvironmentIdsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  peopleAtom: multiplayerEnvironment.peopleAtom,
  watchSync: multiplayerEnvironment.watchSync,
  watchedThreadShellAtom: environmentThreadShells.watchedThreadShellAtom,
});
export const watchReader = threadWatches.createReader();
