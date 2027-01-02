import { createModelUpgrades } from "@t3tools/client-runtime/state/model-upgrades";

import { useComposerDraftStore } from "../composerDraftStore";
import { randomUUID } from "../lib/utils";
import { invitations } from "./multiplayer";
import { environmentSummaries } from "./presentation";
import { projectEnvironment } from "./projects";
import { serverEnvironment } from "./server";
import { multiplayerEnvironment, threadEnvironment } from "./threads";

const key = "t3code:model-upgrades:v1";
export const modelUpgrades = createModelUpgrades({
  read: () => window.localStorage.getItem(key),
  write: (json) => window.localStorage.setItem(key, json),
  ownEnvironmentIdsAtom: invitations.ownEnvironmentIdsAtom,
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  identitiesAtom: environmentSummaries.identitiesAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  multiplayer: multiplayerEnvironment,
  openScratch: projectEnvironment.openScratch,
  startTurn: threadEnvironment.startTurn,
  randomId: randomUUID,
  moveLastUsed: (move) =>
    useComposerDraftStore.setState((state) => ({
      stickyModelSelectionByProvider: Object.fromEntries(
        Object.entries(state.stickyModelSelectionByProvider).map(([id, selection]) => [
          id,
          (selection && move(selection)) ?? selection,
        ]),
      ),
    })),
});
