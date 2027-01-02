import { createModelUpgrades } from "@t3tools/client-runtime/state/model-upgrades";
import { File, Paths } from "expo-file-system";

import { writeFileAtomically } from "../lib/atomic-file";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "./atom-registry";
import { invitations } from "./invitations";
import { connectedEnvironmentIdsAtom, environmentIdentitiesAtom } from "./presentation";
import { projectEnvironment } from "./projects";
import { serverEnvironment } from "./server";
import { multiplayerEnvironment, threadEnvironment } from "./threads";
import {
  setStickyComposerModelSelection,
  stickyComposerModelSelectionAtom,
  waitForComposerDraftsLoaded,
} from "./use-composer-drafts";

const file = () => new File(Paths.document, "model-upgrades.json");
export const modelUpgrades = createModelUpgrades({
  read: () => file().textSync(),
  write: (json) => writeFileAtomically(file(), json),
  ownEnvironmentIdsAtom: invitations.ownEnvironmentIdsAtom,
  connectedEnvironmentIdsAtom,
  identitiesAtom: environmentIdentitiesAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  multiplayer: multiplayerEnvironment,
  openScratch: projectEnvironment.openScratch,
  startTurn: threadEnvironment.startTurn,
  randomId: uuidv4,
  moveLastUsed: (move) =>
    void waitForComposerDraftsLoaded().then(() => {
      const selection = appAtomRegistry.get(stickyComposerModelSelectionAtom);
      const moved = selection && move(selection);
      if (moved) setStickyComposerModelSelection(moved);
    }),
});
