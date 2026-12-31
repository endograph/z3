// Refuse a finished Mac app that carries private values or the wrong identity.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { APP_ID, LINK_SCHEME, NAME } from "../../brand/config.mjs";

const run = (command, ...args) =>
  NodeChildProcess.execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** The private beta's build values. They are public: every app of the beta carries them. */
export const BETA_NAMES = ["T3CODE_BETA_PASS_ISSUER", "T3CODE_BETA_PASS_PUBLIC_KEYS"];

/** Every `[name, value, file]` in the env files of `repo` and of the checkout it belongs to. */
export function savedValues(repo) {
  const checkout = NodePath.dirname(
    run("git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir").trim(),
  );
  const saved = [];
  for (const root of new Set([repo, checkout])) {
    for (const file of ["z3/.env", ".env", ".env.local"]) {
      const path = NodePath.join(root, file);
      if (!NodeFS.existsSync(path)) continue;
      for (const line of NodeFS.readFileSync(path, "utf8").split("\n")) {
        const [, name, value] = /^\s*(?:export\s+)?(\w+)=["']?(.*?)["']?\s*$/u.exec(line) ?? [];
        if (value) saved.push([name, value, file]);
      }
    }
  }
  return saved;
}

/** Names for what must not ship, with the text to look for. Messages only ever show the name. */
function privateValues(repo) {
  const values = new Map([
    ["the home folder", NodeOS.homedir()],
    ["the checkout path", repo],
    ["the computer's name", NodeOS.hostname().replace(/\.local$/u, "")],
    ["the git email", run("git", "-C", repo, "config", "user.email").trim()],
  ]);
  for (const [name, value, file] of savedValues(repo)) {
    if (value.length >= 6 && !BETA_NAMES.includes(name)) values.set(`${name} from ${file}`, value);
  }
  return values;
}

/** Whether `value` is still in a file once its own code signature is gone. */
function outsideSignature(file, value) {
  if (file.endsWith("_CodeSignature/CodeResources")) return false;
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-unsigned-"));
  try {
    const copy = NodePath.join(folder, "file");
    NodeFS.copyFileSync(file, copy);
    // On a file that is not code this fails and leaves the copy whole.
    NodeChildProcess.spawnSync("codesign", ["--remove-signature", copy]);
    return NodeFS.readFileSync(copy).includes(value);
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
}

export function inspect(zip, { repo, version, signed, notarized, feedUrl }) {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-inspect-"));
  try {
    run("ditto", "-x", "-k", zip, folder);
    const app = NodePath.join(folder, `${NAME}.app`);
    const plist = JSON.parse(
      run("plutil", "-convert", "json", "-o", "-", NodePath.join(app, "Contents/Info.plist")),
    );
    const schemes = plist.CFBundleURLTypes.flatMap((type) => type.CFBundleURLSchemes);
    const problems = [];
    const values = [...privateValues(repo)].filter(([, value]) => value);
    if (plist.CFBundleIdentifier !== APP_ID) problems.push("wrong bundle id");
    if (plist.CFBundleShortVersionString !== version) problems.push("wrong version");
    if (!schemes.includes(LINK_SCHEME) || schemes.includes("t3code"))
      problems.push("wrong link scheme");
    if (/T3 Code/u.test(JSON.stringify(plist))) problems.push("T3 Code named in Info.plist");
    const feed = NodeFS.readFileSync(
      NodePath.join(app, "Contents/Resources/app-update.yml"),
      "utf8",
    );
    if (!feed.includes(`updaterCacheDirName: ${LINK_SCHEME}-updater`))
      problems.push("wrong update cache");
    if (
      feedUrl &&
      (!feed.includes("provider: generic") ||
        !feed.includes(feedUrl) ||
        !feed.includes("channel: latest"))
    ) {
      problems.push("wrong public update feed");
    }
    if (/pingdotgg/u.test(feed)) problems.push("updates come from T3 Code's releases");

    // Every signature names its Apple team, so that value may be there and nowhere else.
    const team = signed
      ? /^TeamIdentifier=(\w{10})$/mu.exec(
          NodeChildProcess.spawnSync("codesign", ["-dvv", app], { encoding: "utf8" }).stderr,
        )?.[1]
      : undefined;
    // app.asar is not compressed, so its files can be searched in place.
    for (const entry of NodeFS.readdirSync(app, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = NodePath.join(entry.parentPath, entry.name);
      const contents = NodeFS.readFileSync(file);
      for (const [name, value] of values) {
        if (!contents.includes(value)) continue;
        if (value === team && !outsideSignature(file, value)) continue;
        problems.push(`${name} in ${NodePath.relative(app, file)}`);
      }
    }
    if (signed) {
      run("codesign", "--verify", "--deep", "--strict", app);
      if (notarized) {
        run("xcrun", "stapler", "validate", app);
        run("spctl", "--assess", "--type", "execute", app);
      }
    }
    if (problems.length > 0)
      throw new Error(`Do not publish this app:\n- ${problems.join("\n- ")}`);
    console.log(`${NodePath.basename(zip)}: identity right, no private values found`);
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
}
