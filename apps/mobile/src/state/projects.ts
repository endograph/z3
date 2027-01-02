import { createEnvironmentProjectAtoms } from "@t3tools/client-runtime/state/projects";
import { createProjectEnvironmentAtoms } from "@t3tools/client-runtime/state/projects";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { invitations } from "./invitations";
import { environmentSnapshotAtom } from "./shell";
import { serverEnvironment } from "./server";

const allProjects = createEnvironmentProjectAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: environmentSnapshotAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
});
export const environmentProjects = {
  ...allProjects,
  /** Not those of threads this person was invited to, where they can start nothing. */
  projectsAtom: Atom.make((get) => {
    const projects = get(allProjects.projectsAtom);
    const invited = get(invitations.environmentsAtom);
    return invited.size === 0
      ? projects
      : projects.filter(({ environmentId }) => !invited.has(environmentId));
  }).pipe(Atom.withLabel("mobile-usable-projects")),
};
export const projectEnvironment = createProjectEnvironmentAtoms(connectionAtomRuntime, {
  projectAtom: environmentProjects.projectAtom,
});
