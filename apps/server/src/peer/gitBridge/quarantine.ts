import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { BridgeError, type Git } from "./bridgeGit.ts";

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

const risky =
  /(^|\/)(?:\.github\/(?:workflows|actions)\/|\.claude\/|\.vscode\/|\.cursor\/|\.codex\/|\.husky\/|\.githooks\/|(?:\.gitlab-ci\.yml|\.mcp\.json|AGENTS\.md|CLAUDE\.md|t3\.json|\.envrc|\.lfsconfig|\.gitmodules|\.gitattributes|package\.json)$)/i;

const MAX_REVIEW_COMMITS = 100;

export const review = Effect.fn("GitBridge.review")(function* (
  git: Git,
  dir: string,
  objects: string,
  base: string,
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
    const mergeBase = yield* git(dir, ["merge-base", base, tipCommit], { allowMissing: true });
    if (!mergeBase)
      return yield* new BridgeError({
        message: "The commons branch has no shared history with the requested base.",
      });
    const range = mergeBase + ".." + tipCommit;
    const commitCount = Number(yield* git(dir, ["rev-list", "--count", range]));
    let truncated = commitCount > MAX_REVIEW_COMMITS;
    const log = yield* git(
      dir,
      ["log", "--no-show-signature", "--format=%H %s", `-${MAX_REVIEW_COMMITS}`, range],
      {
        maxBytes: 32768,
        truncate: true,
        onTruncated: () => {
          truncated = true;
        },
      },
    );
    const diff = [
      "-c",
      "diff.external=",
      "-c",
      "core.textconv=false",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
    ];
    const diffstat = yield* git(dir, [...diff, "--stat=100,70,100", range, "--"], {
      maxBytes: 16384,
      truncate: true,
      onTruncated: () => {
        truncated = true;
      },
    });
    const changes = yield* git(dir, [...diff, "--raw", "--no-abbrev", "-z", range, "--"]);
    const records = changes.split("\0");
    const flagged = new Set<string>();
    const blobs = new Map<string, string[]>();
    for (let i = 0; i + 1 < records.length; i += 2) {
      const file = records[i + 1]!;
      if (risky.test(file)) flagged.add(file);
      const [, mode, , oid] = records[i]!.split(" ");
      if (mode === "120000" || mode === "160000") flagged.add(file);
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
        for (const oid of pointers) for (const file of blobs.get(oid!) ?? []) flagged.add(file);
      }
    }
    return {
      tipCommit,
      mergeBase,
      commitCount,
      commits: log ? log.split("\n") : [],
      diffstat,
      flaggedFiles: [...flagged],
      truncated,
    };
  }).pipe(Effect.ensuring(fs.remove(alternates, { force: true }).pipe(Effect.ignore)));
});
