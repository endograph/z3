import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type { Git } from "./bridgeGit.ts";

/**
 * `<commit>` is a received commit, by a UUID in older versions. `<linkedProject>/<branch>` is what
 * this machine sent, and only that is trusted as a review base.
 */
export const commonsRefs = (environmentId: EnvironmentId) => `refs/t3code/commons/${environmentId}`;
/**
 * `<linkedProject>/<branch>` is a branch's tip at its last receive. Never a review base: it would
 * hide what one receive brought in from the review of the next.
 */
export const receivedRefs = (environmentId: EnvironmentId) =>
  `refs/t3code/received/${environmentId}`;
/** `<link>/<linkedProject>/<branch>` is a branch that may be sent without asking. */
export const approvedRefs = (environmentId: EnvironmentId) =>
  `refs/t3code/approved/${environmentId}`;

interface BridgeRef {
  readonly name: string;
  readonly oid: string;
}

/** The refs below each prefix. Symbolic ones are skipped: the bridge never makes any. */
export const listRefs = (git: Git, cwd: string, ...prefixes: readonly string[]) =>
  git(cwd, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(symref)",
    ...prefixes.map((prefix) => prefix + "/"),
  ]).pipe(
    Effect.map((refs) =>
      refs.split("\n").flatMap((line): BridgeRef[] => {
        const [name, oid, symref] = line.split("\0");
        return name && oid && !symref ? [{ name, oid }] : [];
      }),
    ),
  );

/** Which of `oids` hold a commit that none of `known` reaches. One Git process for them all. */
export const notReachedBy = Effect.fn("GitBridge.notReachedBy")(function* (
  git: Git,
  cwd: string,
  oids: readonly string[],
  known: readonly string[],
) {
  if (oids.length === 0) return new Set<string>();
  const commits = yield* git(cwd, ["rev-list", "--stdin"], {
    stdin: [...oids, ...known.map((oid) => "^" + oid)].join("\n") + "\n",
  });
  const beyond = new Set(commits.split("\n"));
  return new Set(oids.filter((oid) => beyond.has(oid)));
});
