import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  serverPlatforms,
  serverArchiveName,
  releaseVersionPattern,
  serverManifestName,
  serverTreeDigest,
  verifyServerRelease,
} from "../../packages/shared/src/serverRelease.ts";
import { APP_ID, LINK_SCHEME, NAME, REPOSITORY, DIGEST, IS_DEFAULT } from "../brand/config.mjs";

export async function archiveDigest(file) {
  const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-tree-"));
  try {
    NodeChildProcess.execFileSync("tar", ["-xf", file, "-C", tmp, "--strip-components=1"]);
    for (const path of ["t3", "client/index.html", "client/.vite/manifest.json"])
      if (!NodeFS.statSync(NodePath.join(tmp, path)).isFile())
        throw new Error("Incomplete server archive");
    const hash = NodeCrypto.createHash("sha256");
    for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
    return {
      sha256: hash.digest("hex"),
      bytes: NodeFS.statSync(file).size,
      tree: await serverTreeDigest(tmp),
    };
  } finally {
    NodeFS.rmSync(tmp, { recursive: true, force: true });
  }
}

export const installerName = "install-z3.sh";
export function installer(release) {
  let script = NodeFS.readFileSync(new URL("./install.sh", import.meta.url), "utf8")
    .replace("@VERSION@", release.version)
    .replaceAll("@NAME@", NAME)
    .replaceAll("@PROFILE@", LINK_SCHEME)
    .replace("@APP_ID@", APP_ID)
    .replace("@REPOSITORY@", REPOSITORY);
  for (const platform of serverPlatforms)
    script = script.replace("@" + platform + "@", release.archives[platform].sha256);
  return script;
}

function pemSigner(keyFile) {
  const key = NodeCrypto.createPrivateKey(NodeFS.readFileSync(keyFile));
  const publicKey = NodeCrypto.createPublicKey(key)
    .export({ type: "spki", format: "der" })
    .toString("base64");
  return { publicKey, sign: (payload) => NodeCrypto.sign(null, payload, key) };
}

export async function signBuilds(folder, version, signer) {
  if (!releaseVersionPattern.test(version)) throw new Error("Invalid Z3 version");
  const { publicKey, sign } = typeof signer === "string" ? pemSigner(signer) : signer;
  const release = { product: "z3-server", version, archives: {} };
  for (const platform of serverPlatforms) {
    const file = NodePath.join(folder, serverArchiveName(version, platform));
    const receipt = JSON.parse(NodeFS.readFileSync(file + ".json", "utf8"));
    release.commit ??= receipt.commit;
    release.upstreamVersion ??= receipt.upstreamVersion;
    if (
      receipt.branding !== (IS_DEFAULT ? undefined : DIGEST) ||
      receipt.platform !== platform ||
      receipt.commit !== release.commit ||
      receipt.upstreamVersion !== release.upstreamVersion ||
      receipt.version !== version ||
      receipt.publicKey !== publicKey
    )
      throw new Error("Mismatched server builds");
    const asset = await archiveDigest(file);
    if (
      asset.sha256 !== receipt.asset.sha256 ||
      asset.tree !== receipt.asset.tree ||
      asset.bytes !== receipt.asset.bytes
    )
      throw new Error("Build changed since smoke test");
    release.archives[platform] = asset;
  }
  const payload = JSON.stringify(release);
  const body =
    JSON.stringify({
      payload,
      signature: sign(Buffer.from(payload)).toString("base64"),
    }) + "\n";
  verifyServerRelease(body, publicKey);
  NodeFS.writeFileSync(NodePath.join(folder, serverManifestName), body, { flag: "wx" });
  NodeFS.writeFileSync(NodePath.join(folder, installerName), installer(release), { flag: "wx" });
  return release;
}

export function checkRelease(folder, key, version, commit, upstreamVersion) {
  const release = verifyServerRelease(
    NodeFS.readFileSync(NodePath.join(folder, serverManifestName), "utf8"),
    key,
  );
  if (
    release.version !== version ||
    release.commit !== commit ||
    release.upstreamVersion !== upstreamVersion
  )
    throw new Error("Mac and server releases do not match");
  const script = installer(release);
  if (script !== NodeFS.readFileSync(NodePath.join(folder, installerName), "utf8"))
    throw new Error("Installer does not match signed release");
  const assets = serverPlatforms.map((platform) => {
    const name = serverArchiveName(version, platform);
    if (
      NodeCrypto.createHash("sha256")
        .update(NodeFS.readFileSync(NodePath.join(folder, name)))
        .digest("hex") !== release.archives[platform].sha256
    )
      throw new Error("Wrong server archive: " + name);
    return name;
  });
  return { script, files: [...assets, serverManifestName, installerName] };
}
