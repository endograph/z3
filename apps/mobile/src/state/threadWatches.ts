import { createThreadWatches } from "@t3tools/client-runtime/state/thread-watches";
import { File, Paths } from "expo-file-system";

import { writeFileAtomically } from "../lib/atomic-file";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { environmentThreadShells, multiplayerEnvironment } from "./threads";

const file = () => new File(Paths.document, "thread-watches.json");
export const threadWatches = createThreadWatches({
  read: () => file().textSync(),
  write: (json) => writeFileAtomically(file(), json),
  connectedEnvironmentIdsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  peopleAtom: multiplayerEnvironment.peopleAtom,
  watchSync: multiplayerEnvironment.watchSync,
  watchedThreadShellAtom: environmentThreadShells.watchedThreadShellAtom,
});
export const watchReader = threadWatches.createReader();
