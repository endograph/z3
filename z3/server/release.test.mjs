import * as NodeAssert from "node:assert";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  serverPlatforms,
  serverArchiveName,
  serverTreeDigest,
  verifyServerRelease,
} from "../../packages/shared/src/serverRelease.ts";
import { archiveDigest, checkRelease, signBuilds } from "./release.mjs";

NodeTest.test("only intact Z3 releases bootstrap a new home", async (t) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-bootstrap-"));
  t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const version = "0.1.19-z3.20261229.1405";
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const pem = NodePath.join(root, "tmp.pem");
  NodeFS.writeFileSync(pem, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  const commit = "a".repeat(40);
  const upstreamVersion = "0.1.19-nightly.20261230.7005";
  const content = NodePath.join(root, "bundle");
  NodeFS.mkdirSync(NodePath.join(content, "client/.vite"), { recursive: true });
  for (const file of ["client/index.html", "client/.vite/manifest.json"])
    NodeFS.writeFileSync(NodePath.join(content, file), "test");
  NodeFS.writeFileSync(
    NodePath.join(content, "t3"),
    `#!/bin/sh
set -eu
if [ "$1" = __public-url ]; then exec "${process.execPath}" "$HOME/parse.mjs" "$2"; fi
echo "$1" >> "$HOME/calls"
if [ "$1" = commons-address ]; then
  [ -e "$HOME/approved" ] || exit 1
  echo "open the link" >&2; echo https://calm-otter-100.onz3.app
fi
if [ "$1" = install ]; then mkdir -p "$T3CODE_INSTALL_BIN_DIR"; ln -sf "$0" "$T3CODE_INSTALL_BIN_DIR/t3"; fi
if [ "$1" = service ] && [ ! -e "$HOME/ready" ]; then exit 1; fi
`,
    { mode: 0o755 },
  );
  // The server's own parser, without the rest of the server.
  const parser = new URL("../../apps/server/src/multiplayer/publicUrl.ts", import.meta.url).href;
  NodeFS.writeFileSync(
    NodePath.join(root, "parse.mjs"),
    `import { parsePublicUrl } from "${parser}";
const parsed = parsePublicUrl([process.argv[2]]);
if ("problem" in parsed) { console.error(parsed.problem); process.exit(1); }
console.log([...(parsed.isAutomatic ? ["auto"] : []), ...parsed.origins].join(",") || "none");
`,
  );
  for (const platform of serverPlatforms) {
    const file = NodePath.join(root, serverArchiveName(version, platform));
    NodeChildProcess.execFileSync("tar", ["-czf", file, "-C", root, "bundle"]);
    NodeFS.writeFileSync(
      file + ".json",
      JSON.stringify({
        version,
        platform,
        commit,
        upstreamVersion,
        publicKey: key,
        asset: await archiveDigest(file),
      }),
    );
  }
  // A signature from the wrong Keychain item must not produce an installer.
  await NodeAssert.strict.rejects(
    signBuilds(root, version, {
      publicKey: key,
      sign: () => Buffer.alloc(64),
    }),
    /Invalid Z3 server release or signature/,
  );
  NodeAssert.strict.equal(NodeFS.existsSync(NodePath.join(root, "z3-server.json")), false);
  const signed = await signBuilds(root, version, pem);
  const { script } = checkRelease(root, key, version, commit, upstreamVersion);
  const text = NodeFS.readFileSync(NodePath.join(root, "z3-server.json"), "utf8");
  NodeAssert.strict.throws(() =>
    verifyServerRelease(text.replace(version, "0.1.19-z3.20261229.1406"), key),
  );
  NodeAssert.strict.throws(() => checkRelease(root, key, version, "b".repeat(40), upstreamVersion));
  NodeFS.writeFileSync(NodePath.join(content, "t3"), "changed");
  NodeAssert.strict.notEqual(await serverTreeDigest(content), signed.archives["linux-x64"].tree);
  NodeFS.writeFileSync(
    NodePath.join(root, "uname"),
    '#!/bin/sh\ncase "$1" in -m) echo x86_64;; *) echo Linux;; esac\n',
    { mode: 0o755 },
  );
  NodeFS.writeFileSync(
    NodePath.join(root, "curl"),
    '#!/bin/sh\nfor arg; do last=$arg; done\ncp "$HOME/$ARCHIVE" "$last"\n',
    { mode: 0o755 },
  );
  NodeFS.writeFileSync(NodePath.join(root, "systemctl"), '#!/bin/sh\n[ -f "$HOME/manager" ]\n', {
    mode: 0o755,
  });
  const commons = ["--commons", "--public-url", "https://commons.example.com"];
  const run = (ARCHIVE, args = commons) =>
    NodeChildProcess.spawnSync("sh", ["-s", "--", ...args], {
      input: script,
      encoding: "utf8",
      env: { HOME: root, PATH: root + ":/usr/bin:/bin", ARCHIVE },
    });
  NodeAssert.strict.notEqual(run("z3-server.json").status, 0);
  NodeAssert.strict.equal(NodeFS.existsSync(NodePath.join(root, ".z3")), false);
  const archive = serverArchiveName(version, "linux-x64");
  NodeAssert.strict.match(run(archive, ["--commons"]).stderr, /--public-url https/);
  NodeAssert.strict.notEqual(run(archive).status, 0);
  NodeAssert.strict.equal(NodeFS.existsSync(NodePath.join(root, ".z3")), false);
  NodeFS.writeFileSync(NodePath.join(root, "manager"), "");
  for (const address of [
    "",
    "https://commons.example.com/join",
    "https://Commons.example.com",
    "https://commons.example.com:443",
    "none,https://commons.example.com",
    "https://commons.example.com\nX=1",
  ]) {
    const refused = run(archive, ["--commons", "--public-url", address]);
    NodeAssert.strict.notEqual(refused.status, 0, address);
    NodeAssert.strict.match(refused.stderr, /--public-url/);
    NodeAssert.strict.equal(NodeFS.existsSync(NodePath.join(root, ".z3")), false);
  }
  NodeAssert.strict.notEqual(run("z3-server.json").status, 0);
  NodeAssert.strict.equal(NodeFS.existsSync(NodePath.join(root, ".z3")), false);
  NodeAssert.strict.notEqual(run(archive).status, 0);
  NodeAssert.strict.equal(NodeFS.existsSync(NodePath.join(root, ".z3/.z3-installing")), true);
  const pending = NodePath.join(root, ".z3/.z3-installing");
  for (const request of [
    "0.1.19-z3.20261229.1406 --commons",
    "0.1.20-z3.20261228.1 --commons",
    "0.1.19-z3.20261228.1 personal",
    "invalid",
  ]) {
    NodeFS.writeFileSync(pending, request);
    NodeAssert.strict.notEqual(run(archive).status, 0);
  }
  NodeFS.writeFileSync(pending, "0.1.19-z3.20261229.905 --commons");
  const unit = NodePath.join(root, ".config/systemd/user/z3-server.service");
  NodeFS.mkdirSync(NodePath.dirname(unit), { recursive: true });
  NodeFS.writeFileSync(unit, "");
  NodeAssert.strict.notEqual(run(archive).status, 0);
  NodeFS.unlinkSync(unit);
  NodeAssert.strict.notEqual(run(archive).status, 0);
  NodeAssert.strict.equal(NodeFS.readFileSync(pending, "utf8").trim(), version + " --commons");
  NodeFS.writeFileSync(NodePath.join(root, "ready"), "");
  const result = run(archive);
  NodeAssert.strict.equal(result.status, 0, result.stderr);
  NodeAssert.strict.equal(
    NodeFS.readFileSync(NodePath.join(root, ".z3/service.env"), "utf8"),
    "T3CODE_SHARED=true\nT3CODE_PUBLIC_URL=https://commons.example.com\n",
  );
  NodeAssert.strict.notEqual(run(archive).status, 0);
  NodeAssert.strict.equal(
    NodeFS.readFileSync(NodePath.join(root, "calls"), "utf8"),
    "install\nservice\n".repeat(3),
  );

  // An address of ours: nothing is registered before someone approved it, and a retry goes on.
  NodeFS.rmSync(NodePath.join(root, ".z3"), { recursive: true });
  NodeFS.rmSync(NodePath.join(root, "calls"));
  const automatic = ["--commons", "--public-url", "auto,https://commons.example.com"];
  NodeAssert.strict.notEqual(run(archive, automatic).status, 0);
  NodeAssert.strict.equal(NodeFS.existsSync(NodePath.join(root, ".z3/service.env")), false);
  NodeFS.writeFileSync(NodePath.join(root, "approved"), "");
  const approved = run(archive, automatic);
  NodeAssert.strict.equal(approved.status, 0, approved.stderr);
  NodeAssert.strict.match(approved.stderr, /open the link/);
  NodeAssert.strict.match(approved.stdout, /at https:\/\/calm-otter-100\.onz3\.app\./);
  NodeAssert.strict.equal(
    NodeFS.readFileSync(NodePath.join(root, ".z3/service.env"), "utf8"),
    "T3CODE_SHARED=true\nT3CODE_PUBLIC_URL=https://calm-otter-100.onz3.app,https://commons.example.com\n",
  );
});
