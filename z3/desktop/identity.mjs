#!/usr/bin/env node
// Rename a stock app with icons from icon.sh. Install boot.cjs separately before signing.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

if (process.env.Z3_BRANDING_DIR && !(await import("../brand/config.mjs")).IS_DEFAULT) {
  throw new Error("This older Mac build only supports Z3. Use z3/desktop/installer/build.mjs.");
}

const NAME = "Z3";
const BUNDLE_ID = "codes.foxnet.z3";
const [source, target, icons] = process.argv.slice(2);
if (!icons || NodePath.basename(target) !== `${NAME}.app`) {
  console.error("usage: identity.mjs <stock .app> <path>/Z3.app <icon dir>");
  process.exit(2);
}
const readPlist = (file) =>
  JSON.parse(
    NodeChildProcess.execFileSync("plutil", ["-convert", "json", "-o", "-", file], {
      encoding: "utf8",
    }),
  );
const writePlist = (file, value) => {
  NodeFS.writeFileSync(file, JSON.stringify(value));
  NodeChildProcess.execFileSync("plutil", ["-convert", "xml1", file]);
};

const stockId = readPlist(NodePath.join(source, "Contents/Info.plist")).CFBundleIdentifier;
const stockName = readPlist(NodePath.join(source, "Contents/Info.plist")).CFBundleName;
const rename = (value) => value.replace(stockName, NAME);
NodeFS.renameSync(source, target);

// Electron finds its helpers by the main bundle's CFBundleName, so they move too.
const rebrand = (bundle) => {
  const file = NodePath.join(bundle, "Contents/Info.plist");
  const plist = readPlist(file);
  const executable = rename(plist.CFBundleExecutable);
  NodeFS.renameSync(
    NodePath.join(bundle, "Contents/MacOS", plist.CFBundleExecutable),
    NodePath.join(bundle, "Contents/MacOS", executable),
  );
  plist.CFBundleExecutable = executable;
  plist.CFBundleName = rename(plist.CFBundleName);
  if (plist.CFBundleDisplayName) plist.CFBundleDisplayName = rename(plist.CFBundleDisplayName);
  plist.CFBundleIdentifier = plist.CFBundleIdentifier.replace(stockId, BUNDLE_ID);
  return { file, plist };
};
const frameworks = NodePath.join(target, "Contents/Frameworks");
let helpers = 0;
for (const name of NodeFS.readdirSync(frameworks)) {
  if (!name.startsWith(`${stockName} Helper`)) continue;
  const moved = NodePath.join(frameworks, rename(name));
  NodeFS.renameSync(NodePath.join(frameworks, name), moved);
  const { file, plist } = rebrand(moved);
  writePlist(file, plist);
  helpers += 1;
}
if (helpers !== 4) throw new Error(`expected 4 Electron helpers, found ${helpers}`);

const { file, plist } = rebrand(target);
const links = plist.CFBundleURLTypes.find((type) => type.CFBundleURLSchemes.includes("t3code"));
links.CFBundleURLName = NAME;
links.CFBundleURLSchemes = ["z3"];
// macOS shows these when it asks for a permission.
for (const [key, value] of Object.entries(plist)) {
  if (key.endsWith("UsageDescription")) plist[key] = value.replace("T3 Code", NAME);
}
plist.CFBundleIconFile = "app-icon";
plist.CFBundleIconName = "app-icon";
writePlist(file, plist);
const resources = NodePath.join(target, "Contents/Resources");
for (const icon of ["Assets.car", "app-icon.icns"]) {
  NodeFS.copyFileSync(NodePath.join(icons, icon), NodePath.join(resources, icon));
}

NodeFS.copyFileSync(NodePath.join(icons, "icon.png"), NodePath.join(resources, "z3-icon.png"));

// T3 Code's releases would replace this app. Without a feed it does not look for any.
NodeFS.rmSync(NodePath.join(resources, "app-update.yml"));
