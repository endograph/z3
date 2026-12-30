#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { REPOSITORY } from "../brand/config.mjs";
import { signBuilds, installer, installerName } from "./release.mjs";
const [version, folder, key] = process.argv.slice(2);

async function withKeychain() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone signer runs without workspace dependencies.
  if (process.platform !== "darwin") throw new Error("Keychain signing requires macOS.");
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-sign-"));
  const exe = NodePath.join(dir, "Z3 Server Signer");
  try {
    NodeChildProcess.execFileSync("/usr/bin/swiftc", [
      NodePath.join(import.meta.dirname, "SigningKey.swift"),
      "-o",
      exe,
    ]);
    const run = (action, input) =>
      NodeChildProcess.execFileSync(exe, [action], { input, encoding: "utf8" }).trim();
    if (!folder && version === "--create-key") return console.log(run("create"));
    const publicKey = run("public");
    if (!folder && version === "--public-key") return console.log(publicKey);
    const sign = (payload) => Buffer.from(run("sign", payload), "base64");
    if (!folder && version === "--check-key") {
      const challenge = NodeCrypto.randomBytes(32);
      const verifier = NodeCrypto.createPublicKey({
        key: Buffer.from(publicKey, "base64"),
        format: "der",
        type: "spki",
      });
      if (!NodeCrypto.verify(null, challenge, verifier, sign(challenge)))
        throw new Error("Signing key does not match the public key.");
      return console.log("Verified the Z3 server signing key.");
    }
    return await signBuilds(folder, version, { publicKey, sign });
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

if (!folder && ["--create-key", "--public-key", "--check-key"].includes(version)) {
  await withKeychain();
  process.exit(0);
}
if (!key) throw new Error("Use sign.mjs VERSION FOLDER PRIVATE_KEY|--keychain");
const release =
  key === "--keychain" ? await withKeychain() : await signBuilds(folder, version, key);
console.log("Signed Z3", version, "at", release.commit);
const hash = NodeCrypto.createHash("sha256").update(installer(release)).digest("hex");
console.log(
  `(set -eu; f=$(mktemp); trap 'rm -f "$f"' EXIT; curl --proto '=https' --proto-redir '=https' -fsSL https://github.com/${REPOSITORY}/releases/download/v${version}/${installerName} -o "$f"; if command -v sha256sum >/dev/null; then h=$(sha256sum <"$f"); else h=$(shasum -a 256 <"$f"); fi; [ "\${h%% *}" = "${hash}" ] && sh "$f")`,
);
