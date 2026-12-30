import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { BridgeError, type Git } from "./bridgeGit.ts";
import { capFlagged, type ContentKind, flaggedKind } from "./flaggedFiles.ts";

/**
 * Creates a bare quarantine repository without alternates so incoming fetches can only resolve
 * objects supplied by the hub or explicitly fetched shared anchor refs.
 */
export const isolatedRepository = Effect.fn("GitBridge.isolatedRepository")(function* (
  git: Git,
  format: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-bridge-" });
  yield* git(dir, ["init", "--bare", "--template=", "--object-format=" + format, "."]);
  return dir;
});

export const seedAnchors = Effect.fn("GitBridge.seedAnchors")(function* (
  git: Git,
  quarantineDir: string,
  localRepoCwd: string,
  anchorRefs: readonly string[],
) {
  if (anchorRefs.length === 0) return;
  yield* git(
    quarantineDir,
    [
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "--",
      localRepoCwd,
      ...anchorRefs.map((ref, index) => `${ref}:refs/anchors/${index}`),
    ],
    { env: { GIT_ALLOW_PROTOCOL: "file" } },
  );
});

const MAX_REVIEW_COMMITS = 100;
const DIFF = [
  "-c",
  "diff.external=",
  "-c",
  "core.textconv=false",
  "diff",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
];

export interface ReviewBases {
  /** Commits this machine trusts. What none of them has is what there is to review. */
  readonly trusted: readonly string[];
  /** The branch's tip at the last receive. It was not necessarily reviewed, so it is no base. */
  readonly previousTip: string | undefined;
}

export const review = Effect.fn("GitBridge.review")(function* (
  git: Git,
  dir: string,
  objects: string,
  { trusted, previousTip }: ReviewBases,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (/[\r\n]/.test(objects))
    return yield* new BridgeError({ message: "Invalid Git object directory." });
  const tipCommit = yield* git(dir, ["rev-parse", "--verify", "refs/heads/incoming^{commit}"]);
  // Attach local objects only after the network fetch completes so base/diffstat can resolve
  // local commits without exposing unshared objects during pack verification.
  const alternates = path.join(dir, "objects", "info", "alternates");
  yield* fs.writeFileString(alternates, objects + "\n");
  return yield* Effect.gen(function* () {
    // Several bases read as one merge of them all, so the branch starts at the newest it has of any.
    const mergeBase = yield* git(dir, ["merge-base", tipCommit, ...new Set(trusted)], {
      allowMissing: true,
    });
    if (!mergeBase)
      return yield* new BridgeError({
        message: "The commons branch has no shared history with what it is compared with.",
      });
    let truncated = false;
    const onTruncated = () => {
      truncated = true;
    };
    const count = (...revisions: readonly string[]) =>
      git(dir, ["rev-list", "--count", ...revisions, "--"]).pipe(Effect.map(Number));
    const subjects = Effect.fn("GitBridge.review.subjects")(function* (
      ...revisions: readonly string[]
    ) {
      const log = yield* git(
        dir,
        [
          "log",
          "--no-show-signature",
          "--format=%H %s",
          `-${MAX_REVIEW_COMMITS}`,
          ...revisions,
          "--",
        ],
        { maxBytes: 32768, truncate: true, onTruncated },
      );
      return log ? log.split("\n") : [];
    });
    const stat = (from: string) =>
      git(dir, [...DIFF, "--stat=100,70,100", from, tipCommit, "--"], {
        maxBytes: 16384,
        truncate: true,
        onTruncated,
      });
    // The merge base covers only one of several bases, and the others' commits are not new either.
    const incoming = [tipCommit, ...new Set(trusted.map((oid) => "^" + oid))];
    const commitCount = yield* count(...incoming);
    const commits = yield* subjects(...incoming);
    const diffstat = yield* stat(mergeBase);
    const changesSince = Effect.fn("GitBridge.review.changesSince")(function* (previous: string) {
      const newCommitCount = yield* count(tipCommit, "^" + previous);
      const droppedCommitCount = yield* count(previous, "^" + tipCommit);
      if (newCommitCount > MAX_REVIEW_COMMITS) onTruncated();
      return {
        previousTip: previous,
        historyRewritten: droppedCommitCount > 0,
        newCommitCount,
        newCommits: yield* subjects(tipCommit, "^" + previous),
        droppedCommitCount,
        diffstat: yield* stat(previous),
      };
    });
    const sinceLastReceive =
      previousTip === undefined ? undefined : yield* changesSince(previousTip);
    if (commitCount > MAX_REVIEW_COMMITS) onTruncated();
    const changes = yield* git(dir, [
      ...DIFF,
      "--raw",
      "--no-abbrev",
      "-z",
      mergeBase,
      tipCommit,
      "--",
    ]);
    const records = changes.split("\0");
    const flagged = new Map<string, number | ContentKind>();
    const blobs = new Map<string, string[]>();
    for (let i = 0; i + 1 < records.length; i += 2) {
      const file = records[i + 1]!;
      const kind = flaggedKind(file);
      if (kind !== undefined) flagged.set(file, kind);
      const [, mode, , oid] = records[i]!.split(" ");
      if (mode === "120000" || mode === "160000") flagged.set(file, "link");
      if (oid && mode?.startsWith("100")) {
        const paths = blobs.get(oid) ?? [];
        paths.push(file);
        blobs.set(oid, paths);
      }
    }
    if (blobs.size) {
      const sizes = yield* git(dir, ["cat-file", "--batch-check=%(objectname) %(objectsize)"], {
        stdin: [...blobs.keys()].join("\n") + "\n",
      });
      const small = sizes
        .split("\n")
        .filter((row) => Number(row.split(" ")[1]) <= 1024)
        .map((row) => row.split(" ")[0]!);
      if (small.length) {
        const content = yield* git(dir, ["cat-file", "--batch"], {
          stdin: small.join("\n") + "\n",
        });
        const pointers = new Set(
          [
            ...content.matchAll(
              /(?:^|\n)([a-f0-9]{40,64}) blob \d+\nversion https:\/\/git-lfs.github.com\/spec\/v1\r?\n/g,
            ),
          ].map((match) => match[1]),
        );
        for (const oid of pointers)
          for (const file of blobs.get(oid!) ?? [])
            if (!flagged.has(file)) flagged.set(file, "lfs");
      }
    }
    const flaggedFiles = capFlagged(flagged);
    if (flaggedFiles.length < flagged.size) onTruncated();
    return {
      tipCommit,
      mergeBase,
      commitCount,
      commits,
      diffstat,
      flaggedFiles,
      flaggedFileCount: flagged.size,
      ...(sinceLastReceive === undefined ? {} : { sinceLastReceive }),
      truncated,
    };
  }).pipe(Effect.ensuring(fs.remove(alternates, { force: true }).pipe(Effect.ignore)));
});
