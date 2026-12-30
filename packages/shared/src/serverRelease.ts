// oxlint-disable effecttsgo/node-builtin-import -- The offline signer and pre-install builders run this verifier with Node alone.
// Also imported by the release tools before workspace dependencies are installed.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const serverPlatforms = ["darwin-arm64", "linux-arm64", "linux-x64"] as const;
export type ServerPlatform = (typeof serverPlatforms)[number];
/** A Z3 release or build, such as 0.1.19-z3.20261231.1405. */
export const releaseVersionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-z3\.20\d{6}\.(?:0|[1-9]\d{0,3})$/u;
export const serverManifestName = "z3-server.json";
export const serverArchiveName = (version: string, platform: ServerPlatform) =>
  `z3-server-${version}-${platform}.tar.gz`;

export interface ServerRelease {
  readonly product: "z3-server";
  readonly version: string;
  readonly upstreamVersion: string;
  readonly commit: string;
  readonly archives: Record<ServerPlatform, { sha256: string; tree: string; bytes: number }>;
}

export function verifyServerRelease(text: string, publicKey: string): ServerRelease {
  const invalid = new Error("Invalid Z3 server release or signature.");
  if (text.length > 16384) throw invalid;
  const { payload, signature } = JSON.parse(text);
  const key = NodeCrypto.createPublicKey({
    key: Buffer.from(publicKey, "base64"),
    type: "spki",
    format: "der",
  });
  if (
    key.asymmetricKeyType !== "ed25519" ||
    typeof payload !== "string" ||
    typeof signature !== "string" ||
    !NodeCrypto.verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64"))
  )
    throw invalid;
  const release: ServerRelease = JSON.parse(payload);
  const digest = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
  if (
    release.product !== "z3-server" ||
    typeof release.version !== "string" ||
    !releaseVersionPattern.test(release.version) ||
    !/^[a-f0-9]{40}$/u.test(release.commit) ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(release.upstreamVersion)
  )
    throw invalid;
  for (const platform of serverPlatforms) {
    const asset = release.archives[platform];
    if (
      !digest(asset.sha256) ||
      !digest(asset.tree) ||
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes <= 0
    )
      throw invalid;
  }
  return release;
}

// The sentinel alone says nothing about a cached executable or the native modules it loads.
export async function serverTreeDigest(root: string) {
  const digest = NodeCrypto.createHash("sha256");
  async function visit(directory: string) {
    const names = await NodeFSP.readdir(NodePath.join(root, directory), { withFileTypes: true });
    for (const entry of names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const name = NodePath.join(directory, entry.name);
      if (name === ".install-complete") continue;
      if (entry.isDirectory()) {
        await visit(name);
      } else {
        if (!entry.isFile()) throw new Error("Unexpected link or device in Z3 archive.");
        const content = NodeCrypto.createHash("sha256");
        for await (const chunk of NodeFS.createReadStream(NodePath.join(root, name)))
          content.update(chunk);
        digest.update(name).update("\0").update(content.digest());
      }
    }
  }
  await visit("");
  return digest.digest("hex");
}
