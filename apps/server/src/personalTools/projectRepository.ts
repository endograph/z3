import { type RepositoryIdentity, repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";

/**
 * The checkout's own repository: a fork is not the one it came from, which the identity prefers.
 * Null when it only names one it came from, since the origin then is something Git cannot name.
 */
export const repositoryKey = (identity: RepositoryIdentity) =>
  identity.origin === undefined && identity.locator.remoteName !== "origin"
    ? null
    : repositoryGroupingKeyOf(identity);

/**
 * The repository a project is of, with the folder in it that it opens, so two projects of one
 * monorepo differ. Null when Git names none for sure. The remote says it, and anyone who can write
 * to the checkout can change that: it tells which tools are relevant, never who may use them.
 */
export const projectRepository = Effect.fn("PersonalTools.projectRepository")(
  function* (project: Pick<OrchestrationProjectShell, "workspaceRoot">) {
    const resolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
    const identity = yield* resolver.resolve(project.workspaceRoot);
    const key = identity === null ? null : repositoryKey(identity);
    if (identity === null || key === null) return null;
    if (identity.rootPath === undefined) return key;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const real = (folder: string) => fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
    const inside = path.relative(
      yield* real(identity.rootPath),
      yield* real(project.workspaceRoot),
    );
    if (inside === "") return key;
    return inside.startsWith("..") || path.isAbsolute(inside)
      ? null
      : `${key}#${inside.split(path.sep).join("/")}`;
  },
  // A lookup that failed names nothing, so nothing matches by it.
  (effect) => effect.pipe(Effect.orElseSucceed(() => null)),
);
