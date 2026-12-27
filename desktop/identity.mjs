#!/usr/bin/env node
// Turn a fresh copy of the T3 Code desktop app into Z3.app, beside vanilla.
//
//   identity.mjs <T3 Code (Nightly).app> <Z3.app> <icon dir>
//
// Moves the bundle to its new name and changes its name, bundle id, URL scheme,
// icon and updater cache. <icon dir> holds Assets.car and app-icon.icns, from
// `icon.sh`. app.asar needs boot.cjs separately, and the result must be signed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const NAME = "Z3";
const BUNDLE_ID = "codes.foxnet.z3";
const [source, target, icons] = process.argv.slice(2);
if (!icons || path.basename(target) !== `${NAME}.app`) {
  console.error("usage: identity.mjs <stock .app> <path>/Z3.app <icon dir>");
  process.exit(2);
}
const readPlist = (file) =>
  JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
const writePlist = (file, value) => {
  fs.writeFileSync(file, JSON.stringify(value));
  execFileSync("plutil", ["-convert", "xml1", file]);
};

const stockId = readPlist(path.join(source, "Contents/Info.plist")).CFBundleIdentifier;
const stockName = readPlist(path.join(source, "Contents/Info.plist")).CFBundleName;
const rename = (value) => value.replace(stockName, NAME);
fs.renameSync(source, target);

// Electron finds its helpers by the main bundle's CFBundleName, so they move too.
const rebrand = (bundle) => {
  const file = path.join(bundle, "Contents/Info.plist");
  const plist = readPlist(file);
  const executable = rename(plist.CFBundleExecutable);
  fs.renameSync(
    path.join(bundle, "Contents/MacOS", plist.CFBundleExecutable),
    path.join(bundle, "Contents/MacOS", executable),
  );
  plist.CFBundleExecutable = executable;
  plist.CFBundleName = rename(plist.CFBundleName);
  if (plist.CFBundleDisplayName) plist.CFBundleDisplayName = rename(plist.CFBundleDisplayName);
  plist.CFBundleIdentifier = plist.CFBundleIdentifier.replace(stockId, BUNDLE_ID);
  return { file, plist };
};
const frameworks = path.join(target, "Contents/Frameworks");
let helpers = 0;
for (const name of fs.readdirSync(frameworks)) {
  if (!name.startsWith(`${stockName} Helper`)) continue;
  const moved = path.join(frameworks, rename(name));
  fs.renameSync(path.join(frameworks, name), moved);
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
const resources = path.join(target, "Contents/Resources");
for (const icon of ["Assets.car", "app-icon.icns"]) {
  fs.copyFileSync(path.join(icons, icon), path.join(resources, icon));
}

const feed = path.join(resources, "app-update.yml");
fs.writeFileSync(
  feed,
  fs.readFileSync(feed, "utf8").replace(/^updaterCacheDirName:.*$/m, "updaterCacheDirName: z3-updater"),
);
