import { createExploreAtom } from "@t3tools/client-runtime/state/explore";
import { environmentCatalog } from "../connection/catalog";
import { environmentPresentations } from "./presentation";
import { environmentShell } from "./shell";
import { environmentProjects } from "./projects";
import { environmentThreadShells, multiplayerEnvironment } from "./threads";
import { invitations } from "./invitations";
export const exploreAtom = createExploreAtom({
  catalog: environmentCatalog,
  presentations: environmentPresentations,
  statusAtom: environmentShell.statusAtom,
  idsAtom: invitations.ownEnvironmentIdsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  shells: environmentThreadShells,
  multiplayerAtom: multiplayerEnvironment.stateAtom,
});
