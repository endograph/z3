#!/usr/bin/env node
// One native build per platform. No signing key is needed on a builder.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { serverPlatforms, serverArchiveName } from "../../packages/shared/src/serverRelease.ts";
import { DIGEST, IS_DEFAULT } from "../brand/config.mjs";
import { brand } from "../brand/brand.mjs";
import { checkVersion, upstreamVersionOf } from "../desktop/installer/version.mjs";
import { archiveDigest } from "./release.mjs";

const [version, folder, ref = "HEAD"] = process.argv.slice(2);
// oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone builder runs before workspace dependencies exist and packages its own Node runtime.
const platform = process.platform + "-" + process.arch;
const [os, arch] = platform.split("-");
if (!version || !folder || !serverPlatforms.includes(platform))
  throw new Error("Use build.mjs VERSION OUTPUT [REF] on Apple silicon or Linux arm64/x64");
const publicKey = process.env.Z3_SERVER_PUBLIC_KEY;
if (
  !publicKey ||
  NodeCrypto.createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" })
    .asymmetricKeyType !== "ed25519"
)
  throw new Error("Set Z3_SERVER_PUBLIC_KEY to the release public key");
const repo = NodePath.resolve(import.meta.dirname, "../..");
const git = (...args) =>
  NodeChildProcess.execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const commit = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
const upstreamVersion = upstreamVersionOf(repo, commit);
checkVersion(version, upstreamVersion);
const out = NodePath.resolve(folder);
NodeFS.mkdirSync(out, { recursive: true });
const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-server-"));
const source = NodePath.join(work, "src");
const env = {
  HOME: NodeOS.homedir(),
  TMPDIR: NodeOS.tmpdir(),
  LANG: "en_US.UTF-8",
  APP_VERSION: upstreamVersion,
  PATH: [
    NodePath.join(source, "node_modules/.bin"),
    NodePath.dirname(process.execPath),
    NodePath.join(NodeOS.homedir(), ".cargo/bin"),
    NodePath.join(work, "bin"),
    "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  ].join(":"),
  RUSTFLAGS: `--remap-path-prefix=${NodeOS.homedir()}=/build --remap-path-prefix=${work}=/src`,
};
const run = (cmd, ...args) =>
  NodeChildProcess.execFileSync(cmd, args, { cwd: source, env, stdio: "inherit" });
try {
  git("clone", "--quiet", "--shared", "--no-checkout", repo, source);
  run("git", "sparse-checkout", "set", "--no-cone", "/*", "!/.repos/");
  run("git", "checkout", "--quiet", "--detach", commit);
  NodeFS.mkdirSync(NodePath.join(work, "bin"));
  const pnpm = NodeChildProcess.execFileSync("sh", ["-c", "command -v pnpm"], {
    encoding: "utf8",
  }).trim();
  NodeFS.symlinkSync(NodeFS.realpathSync(pnpm), NodePath.join(work, "bin/pnpm"));
  run("pnpm", "install", "--frozen-lockfile", "--reporter=silent");
  await brand(source, "standalone", { version, upstreamVersion, serverPublicKey: publicKey });
  run("node", "scripts/update-release-package-versions.ts", upstreamVersion);
  run("pnpm", "--dir", "apps/web", "run", "build");
  NodeFS.cpSync(
    NodePath.join(source, "apps/web/dist"),
    NodePath.join(source, "apps/server/dist/client"),
    {
      recursive: true,
    },
  );
  run("node", "apps/server/scripts/cli.ts", "build-exe");
  run(
    "cargo",
    "build",
    "--locked",
    "--release",
    "--manifest-path",
    "native/resource-monitor/Cargo.toml",
  );
  NodeFS.mkdirSync(NodePath.join(work, "monitor", platform), { recursive: true });
  NodeFS.copyFileSync(
    NodePath.join(source, "native/resource-monitor/target/release/t3-resource-monitor"),
    NodePath.join(work, "monitor", platform, "t3-resource-monitor"),
  );
  const signing = [
    "T3CODE_CLI_MAC_SIGN_IDENTITY",
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
  ];
  if (os === "darwin") {
    for (const key of signing) if (process.env[key]) env[key] = process.env[key];
  }
  run(
    "node",
    "scripts/build-cli-archive.ts",
    "--platform",
    os === "darwin" ? "mac" : "linux",
    "--arch",
    arch,
    "--version",
    version,
    "--resource-monitor-dir",
    NodePath.join(work, "monitor"),
    "--output-dir",
    work,
  );
  const archive = NodePath.join(work, `t3-${version}-${platform}.tar.gz`);
  for (const name of signing) delete env[name];
  run("node", "scripts/smoke-cli-archive.ts", "--archive", archive, "--expect-version", version);
  const file = NodePath.join(out, serverArchiveName(version, platform));
  const asset = await archiveDigest(archive);
  NodeFS.copyFileSync(archive, file, NodeFS.constants.COPYFILE_EXCL);
  NodeFS.writeFileSync(
    file + ".json",
    JSON.stringify({
      commit,
      platform,
      version,
      upstreamVersion,
      publicKey,
      asset,
      ...(!IS_DEFAULT ? { branding: DIGEST } : {}),
    }) + "\n",
    { flag: "wx" },
  );
  console.log(file);
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}
