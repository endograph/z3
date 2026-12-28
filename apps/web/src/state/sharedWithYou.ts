import { createSharedWithYouAtom } from "@t3tools/client-runtime/state/thread-sharing";

import { environmentCatalog } from "../connection/catalog";
import { invitations } from "./multiplayer";
import { environmentThreadShells } from "./threads";
import { threadWatches } from "./threadWatches";

export const sharedWithYouAtom = createSharedWithYouAtom({
  invitations,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  watchedRowsAtom: threadWatches.rowsAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
});
