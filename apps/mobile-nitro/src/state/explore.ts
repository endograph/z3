import { createExploreAtom } from "@t3tools/client-runtime/state/explore";
import { environmentCatalog, environmentPresentations, environmentShell } from "./environments.ts";
import { environmentProjects, environmentThreadShells } from "./threads.ts";
import { multiplayerEnvironment, invitations } from "./multiplayer.ts";
export const exploreAtom = createExploreAtom({
  catalog: environmentCatalog,
  presentations: environmentPresentations,
  statusAtom: environmentShell.statusAtom,
  idsAtom: invitations.ownEnvironmentIdsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  shells: environmentThreadShells,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
});
