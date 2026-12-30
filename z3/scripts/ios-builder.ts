/// <reference types="node" />
// oxlint-disable effecttsgo/node-builtin-import -- Local macOS build tooling, also used without the app runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

function startTime(pid: number) {
  const ps = NodeChildProcess.spawnSync("ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  return ps.stdout?.trim();
}

// macOS lockf on an inherited descriptor leaves the flock on our open file description.
// The kernel arbitrates takeover even if multiple waiters see the same stale owner.
export function tryLock(root: string, label: string) {
  NodeFS.mkdirSync(root, { recursive: true });
  const file = NodePath.join(root, "ios.lock");
  const fd = NodeFS.openSync(file, "a+");
  try {
    const result = NodeChildProcess.spawnSync("/usr/bin/lockf", ["-s", "-t", "0", "3"], {
      stdio: ["ignore", "pipe", "pipe", fd],
    });
    if (result.status === 75) {
      const [pid, started, owner] = NodeFS.readFileSync(file, "utf8").split("\n");
      const holder =
        started && startTime(Number(pid)) === started
          ? `${owner} (PID ${pid}, started ${started})`
          : "another iOS build";
      NodeFS.closeSync(fd);
      return { holder };
    }
    if (result.status !== 0) throw result.error ?? new Error(result.stderr.toString());
    NodeFS.ftruncateSync(fd);
    NodeFS.writeFileSync(fd, [process.pid, startTime(process.pid), label].join("\n"));
    return { fd, release: () => NodeFS.closeSync(fd) };
  } catch (error) {
    NodeFS.closeSync(fd);
    throw error;
  }
}

function git(cwd: string, args: string[], index?: string) {
  return NodeChildProcess.execFileSync(
    "nice",
    ["-n", "10", "git", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd,
      env: {
        ...process.env,
        GIT_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_COMMON_DIR: undefined,
        GIT_INDEX_FILE: index,
      },
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trimEnd();
}

export function syncBuilder(repo: string, root: string) {
  const builder = NodePath.join(root, "worktree");
  if (!NodeFS.existsSync(builder)) {
    git(repo, ["worktree", "add", "--detach", "--no-checkout", builder, "HEAD"]);
    NodeFS.writeFileSync(
      NodePath.join(root, "builder"),
      git(builder, ["rev-parse", "--absolute-git-dir"]),
    );
  }
  const common = (cwd: string) =>
    git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (
    NodeFS.realpathSync(builder) === NodeFS.realpathSync(repo) ||
    git(builder, ["rev-parse", "--absolute-git-dir"]) !==
      NodeFS.readFileSync(NodePath.join(root, "builder"), "utf8") ||
    common(repo) !== common(builder) ||
    git(builder, ["branch", "--show-current"])
  ) {
    throw new Error("Expected the dedicated detached iOS worktree");
  }

  // Seed from the real index so staged additions (including forced files) are tracked.
  // read-tree updates just the changed paths, with no commits, hooks or branch movement.
  const temp = NodeFS.mkdtempSync(NodePath.join(root, "snapshot-"));
  try {
    const index = NodePath.join(temp, "index");
    NodeFS.copyFileSync(
      git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "index"]),
      index,
    );
    git(repo, ["add", "-A"], index);
    const tree = git(repo, ["write-tree"], index);
    // Some generators touch their inputs. Refresh stat-only changes before forcing the checkout.
    git(builder, ["update-index", "-q", "--refresh"]);
    git(builder, ["read-tree", "--reset", "-u", tree]);
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
  return builder;
}

function stamp(file: string, inputs: string, outputs: string[]) {
  const digest = NodeCrypto.createHash("sha256").update(inputs).digest("hex");
  if (
    outputs.every((path) => NodeFS.existsSync(path)) &&
    NodeFS.existsSync(file) &&
    NodeFS.readFileSync(file, "utf8") === digest
  )
    return undefined;
  // Never reuse a partially installed project, even when switching back to its old inputs.
  NodeFS.rmSync(file, { force: true });
  return () => NodeFS.writeFileSync(file, digest);
}

export const installArgs = [
  "--filter",
  "@t3tools/mobile...",
  "--filter",
  "@t3tools/mobile-nitro...",
  "install",
  "--frozen-lockfile",
];

export function dependencies(builder: string) {
  return stamp(
    NodePath.resolve(builder, "../dependencies"),
    git(builder, ["ls-files", "-s", "--", "pnpm-lock.yaml", "patches"]),
    [
      NodePath.join(builder, "apps/mobile/node_modules/expo"),
      NodePath.join(builder, "apps/mobile-nitro/node_modules/.bin/nitro-ui"),
    ],
  );
}

export function expoProject(builder: string, config: string) {
  // CocoaPods globs local Swift files at install time. Keep their paths and modes in
  // the key, but let Xcode handle edits to existing sources without recreating Pods.
  const inputs = git(builder, [
    "ls-files",
    "-sz",
    "--",
    "pnpm-lock.yaml",
    "patches",
    "assets",
    "apps/mobile/assets",
    "apps/mobile/app.config.ts",
    "apps/mobile/package.json",
    "apps/mobile/plugins",
    "apps/mobile/modules",
    "apps/mobile/deps",
  ]).replace(
    /100644 [a-f0-9]+ 0\t(apps\/mobile\/modules\/[^/]+\/ios\/[^\0]+\.swift\0)/g,
    "100644 $1",
  );
  return stamp(NodePath.resolve(builder, "../expo-project"), config + inputs, [
    NodePath.join(builder, "apps/mobile/ios/T3CodeDev.xcworkspace/contents.xcworkspacedata"),
    NodePath.join(builder, "apps/mobile/ios/Pods/Manifest.lock"),
    NodePath.join(builder, "apps/mobile/ios/Pods/Pods.xcodeproj/project.pbxproj"),
  ]);
}
