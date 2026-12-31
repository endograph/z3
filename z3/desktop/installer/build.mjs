#!/usr/bin/env node
// Build Z3's Mac installers from a commit, in a clean clone. See z3/docs/desktop-release.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { checkRelease } from "../../server/release.mjs";
import { brand } from "../../brand/brand.mjs";
import { check } from "../../brand/check.mjs";
import { ARTIFACT, DESKTOP_FEED, NAME, REPOSITORY, LINK_SCHEME } from "../../brand/config.mjs";
import { BETA_NAMES, inspect, savedValues } from "./inspect.mjs";
import { checkVersion, newVersion, upstreamVersionOf } from "./version.mjs";

const { values: options } = NodeUtil.parseArgs({
  options: {
    version: { type: "string" },
    ref: { type: "string", default: "HEAD" },
    arch: { type: "string", multiple: true, default: ["arm64"] },
    out: { type: "string" },
    servers: { type: "string" },
    signed: { type: "boolean", default: false },
    "test-feed-port": { type: "string" },
  },
});
const repo = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../../..");
const capture = (command, args, cwd = repo) =>
  NodeChildProcess.execFileSync(command, args, { cwd, encoding: "utf8" }).trim();

const commit = capture("git", ["rev-parse", `${options.ref}^{commit}`]);
const upstreamVersion = upstreamVersionOf(repo, commit);
if (options.signed) {
  NodeChildProcess.execFileSync(
    "python3",
    [NodePath.join(repo, "z3/scripts/z3-features.py"), "check", commit],
    { stdio: "inherit" },
  );
}
const version = options.version ?? newVersion(upstreamVersion);
checkVersion(version, upstreamVersion);
const serverPublicKey = process.env.Z3_SERVER_PUBLIC_KEY;
if (Boolean(serverPublicKey) !== Boolean(options.servers))
  throw new Error("Supply both --servers and Z3_SERVER_PUBLIC_KEY to ship server updates");
const servers =
  options.servers &&
  checkRelease(options.servers, serverPublicKey, version, commit, upstreamVersion);
const out = NodePath.resolve(
  options.out ??
    NodePath.join(repo, "z3/private/desktop", LINK_SCHEME === "z3" ? "" : LINK_SCHEME, version),
);

// Paths end up in source maps and build logs, so this one names no person.
const work = "/private/tmp/z3-desktop-release";
const source = NodePath.join(work, "src");
NodeFS.rmSync(work, { recursive: true, force: true });
NodeFS.mkdirSync(NodePath.join(work, "bin"), { recursive: true });
const git = (...args) => capture("git", args, source);
capture("git", ["clone", "--quiet", "--shared", "--no-checkout", repo, source]);
git("sparse-checkout", "set", "--no-cone", "/*", "!/.repos/");
git("checkout", "--quiet", "--detach", commit);

// Only named variables reach the build. T3 Code's build bakes in many others, and a developer's
// shell or .env may hold private ones.
const pnpm = capture("sh", ["-c", "command -v pnpm"]);
NodeFS.symlinkSync(NodeFS.realpathSync(pnpm), NodePath.join(work, "bin/pnpm"));
const env = {
  HOME: NodeOS.homedir(),
  TMPDIR: NodeOS.tmpdir(),
  LANG: "en_US.UTF-8",
  // Rust keeps the paths of its sources for error messages.
  RUSTFLAGS: `--remap-path-prefix=${NodeOS.homedir()}=/build`,
  PATH: [
    NodePath.join(work, "bin"),
    NodePath.join(source, "node_modules/.bin"),
    NodePath.dirname(process.execPath),
    NodePath.join(NodeOS.homedir(), ".cargo/bin"),
    "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  ].join(":"),
  ...(options["test-feed-port"] || DESKTOP_FEED
    ? {}
    : { T3CODE_DESKTOP_UPDATE_REPOSITORY: REPOSITORY }),
};
const saved = savedValues(repo);
for (const name of BETA_NAMES) {
  const value = process.env[name] ?? saved.find(([key]) => key === name)?.[1];
  if (value) env[name] = value;
}
if (Boolean(env[BETA_NAMES[0]]) !== Boolean(env[BETA_NAMES[1]])) {
  throw new Error(`Set both ${BETA_NAMES.join(" and ")}, or neither`);
}
if (options.signed) {
  for (const name of ["CSC_NAME", "CSC_KEYCHAIN", "APPLE_KEYCHAIN_PROFILE"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  if (!env.APPLE_KEYCHAIN_PROFILE && !options["test-feed-port"]) {
    throw new Error("--signed needs APPLE_KEYCHAIN_PROFILE, or Apple will not notarize the app");
  }
}
const run = (command, ...args) =>
  NodeChildProcess.execFileSync("nice", ["-n", "10", command, ...args], {
    cwd: source,
    env,
    stdio: "inherit",
  });

console.log(`${NAME} ${version} from ${commit.slice(0, 11)}, on T3 Code ${upstreamVersion}`);
console.log(env[BETA_NAMES[0]] ? "The private beta is on" : "Without the private beta");
run("pnpm", "install", "--frozen-lockfile", "--reporter=silent");
await brand(source, "installer", {
  version,
  upstreamVersion,
  serverPublicKey,
  serverInstaller: servers?.script,
});
run("node", "scripts/i18n-check.ts", "apps/web", "apps/desktop");

if (
  servers &&
  (NodePath.resolve(options.servers) === out ||
    NodePath.resolve(options.servers).startsWith(out + NodePath.sep))
)
  throw new Error("Keep server archives outside the Mac output directory");
NodeFS.rmSync(out, { recursive: true, force: true });
NodeFS.mkdirSync(out, { recursive: true });
for (const [index, arch] of options.arch.entries()) {
  const folder = NodePath.join(work, "out", arch);
  run(
    "node",
    "scripts/build-desktop-artifact.ts",
    "--platform=mac",
    "--target=dmg",
    `--arch=${arch}`,
    `--build-version=${version}`,
    `--output-dir=${folder}`,
    ...(index > 0 ? ["--skip-build"] : []),
    ...(options.signed ? ["--signed"] : []),
    ...(options["test-feed-port"]
      ? ["--mock-updates", "--mock-update-server-port", options["test-feed-port"]]
      : []),
  );
  const leftovers = ["apps/web/dist", "apps/server/dist", "apps/desktop/dist-electron"].flatMap(
    (built) => check("installer", NodePath.join(source, built), source),
  );
  if (leftovers.length > 0) throw new Error(`T3 Code is still in it:\n- ${leftovers.join("\n- ")}`);
  inspect(NodePath.join(folder, `${ARTIFACT}-${version}-${arch}.zip`), {
    repo,
    version,
    signed: options.signed,
    feedUrl: options["test-feed-port"] ? undefined : DESKTOP_FEED,
    notarized: options.signed && Boolean(env.APPLE_KEYCHAIN_PROFILE),
  });
  for (const name of NodeFS.readdirSync(folder)) {
    if (!name.startsWith(`${ARTIFACT}-`)) continue;
    NodeFS.copyFileSync(NodePath.join(folder, name), NodePath.join(out, name));
  }
}
// The local mock feed alone takes its channel from the version suffix.
const manifest = options["test-feed-port"] ? "z3-mac.yml" : "latest-mac.yml";
const manifests = options.arch.map((arch) => NodePath.join(work, "out", arch, manifest));
NodeFS.copyFileSync(manifests[0], NodePath.join(out, "latest-mac.yml"));
if (manifests[1]) {
  run(
    "node",
    "scripts/merge-update-manifests.ts",
    "--platform",
    "mac",
    NodePath.join(out, "latest-mac.yml"),
    manifests[1],
  );
}

if (servers) {
  for (const name of servers.files)
    NodeFS.copyFileSync(NodePath.join(options.servers, name), NodePath.join(out, name));
  NodeFS.writeFileSync(NodePath.join(out, "server-release"), upstreamVersion + "\n");
}
const sums = NodeFS.readdirSync(out)
  .sort()
  .map((name) => {
    const digest = NodeCrypto.createHash("sha256").update(
      NodeFS.readFileSync(NodePath.join(out, name)),
    );
    return `${digest.digest("hex")}  ${name}\n`;
  });
NodeFS.writeFileSync(NodePath.join(out, "SHA256SUMS"), sums.join(""));
NodeFS.writeFileSync(NodePath.join(out, "commit"), `${commit}\n`);
NodeFS.rmSync(work, { recursive: true, force: true });
console.log(`Installers are in ${out}`);
