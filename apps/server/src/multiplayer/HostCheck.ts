import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import * as ExecutionIdentity from "./ExecutionIdentity.ts";

export interface HostProblems {
  /** Stops everyone's work; null when the host is as it was set up. */
  readonly environment: string | null;
  /** By Linux account, each stopping the work of whoever has it. */
  readonly accounts: ReadonlyMap<string, string>;
}

/**
 * Whether this host still keeps people apart. Accounts, sudoers and folders are changed outside
 * T3 Code, so this runs when sharing is set up and whenever the server starts.
 */
export const checkHost = Effect.fn("HostCheck.checkHost")(function* (
  sql: SqlClient.SqlClient,
  folders: ExecutionIdentity.EnvironmentFolders,
  people: ReadonlyArray<string>,
  servicesUser: string | null,
  serverUid = process.getuid?.() ?? 0,
): Effect.fn.Return<HostProblems> {
  const [link] = yield* sql<{
    label: string;
  }>`SELECT label FROM peer_environment_links LIMIT 1`.pipe(Effect.orDie);
  const environment =
    process.getuid?.() === 0
      ? "T3 Code runs as root here. Run it as an account of its own."
      : process.getuid?.() !== serverUid
        ? "T3 Code runs as another account than when sharing was set up."
        : link !== undefined
          ? `This environment is linked to ${link.label}, so people here could work there. Unlink it first.`
          : null;
  const checkouts = yield* sql<{ workspace_root: string }>`
    SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL`.pipe(Effect.orDie);
  const problems = new Map<string, string>();
  yield* Effect.forEach(
    new Set(servicesUser === null ? people : [...people, servicesUser]),
    Effect.fnUntraced(function* (name) {
      const problem = yield* ExecutionIdentity.accountProblem(
        name,
        folders,
        checkouts.map((project) => project.workspace_root),
        name !== servicesUser,
      );
      if (problem !== null) problems.set(name, problem);
    }),
    { discard: true },
  );
  return { environment, accounts: problems };
});
