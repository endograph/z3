import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type * as Path from "effect/Path";

/** Where a commons keeps the bare repositories that are `origin` for its bridge-managed projects. */
export const hubsRoot = (path: Path.Path, stateDir: string) => path.join(stateDir, "peer-git-hubs");

export const hubDirectory = (path: Path.Path, stateDir: string, projectId: ProjectId) =>
  path.join(hubsRoot(path, stateDir), projectId + ".git");
