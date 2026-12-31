#!/usr/bin/env node
// Turn a source tree of this repository into Z3's: write packages/shared/src/distribution.ts, replace
// T3 Code's name in what people read, and swap the icons. TRADEMARK.md asks forks for this. Every Z3
// build runs it on its own copy, never on a working checkout.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import {
  APP_ID,
  AUTOMATION_EMAIL,
  DESKTOP_FEED,
  DIGEST,
  FAVICONS,
  FEATURES,
  LINK_SCHEME,
  MAC_ICON,
  MOBILE_IMAGES,
  NAME,
  NOTICE,
  REPOSITORY,
  STORES,
  TILE,
  WEB_IMAGES,
} from "./config.mjs";
import { brandIdentity } from "./identity.mjs";
import { readCatalog, z3Catalog } from "./catalogs.mjs";
import { keepsCopy, renameCopy, renameOwn, renameSource } from "./rename.mjs";

const DISTRIBUTION = "packages/shared/src/distribution.ts";
const APPS = {
  standalone: ["apps/web", "apps/server"],
  installer: ["apps/web", "apps/desktop", "apps/server", "scripts/build-desktop-artifact.ts"],
  web: ["apps/web"],
  desktop: ["apps/web"],
  server: ["apps/server"],
  // Both phone apps share one set of translations, so both sources have to change.
  mobile: ["apps/mobile", "apps/mobile-nitro/src"],
};
const TEXT = /\.(?:ts|tsx|js|mjs|cjs|html|css|svg|webmanifest|template|swift)$/u;
// Instructions Z3 gives to agents, which upstream has none of.
const OWN_TEXT = /^apps\/server\/src\/multiplayer\/.*\.md$/u;
const CATALOG = /^apps\/\w+\/src\/i18n\/translations\/[\w-]+\.json$/u;
const SKIP = [
  /\.test\.|\.testkit\.|\/testkit\/|\/testing\/|\/fixtures\//u,
  /^apps\/server\/src\/policy\//u,
  // About T3 Code's own issue tracker.
  /^apps\/server\/src\/triage\//u,
];
const BUILT = new Set(["node_modules", "dist", "dist-electron", ".expo"]);

// What a text rule cannot do: [file, from, to]. A port stops here when upstream changed one.
const FIXES = [
  ["apps/web/index.html", /(#boot-shell-logo \{\s*width: )64px/u, "$196px"],
  ["apps/web/index.html", 'src="/apple-touch-icon.png" alt', `src="/${LINK_SCHEME}-mark.svg" alt`],
  // An installed app needs the dark tile, which the tab icon does not have.
  ["apps/web/public/manifest.webmanifest", /\{\s*"src": "\/favicon-32x32\.png",[^}]*\},\s*/u, ""],
  // The icon GitHub shows for T3 Code's own app, which the icons below would replace.
  [
    "apps/web/src/components/T3AppIcon.tsx",
    "../../../../assets/prod/t3-black-web-apple-touch-180.png",
    "../../../../assets/prod/t3-code-for-github.png",
  ],
  ["apps/web/src/components/chat/ThreadDetailsMachineLoad.tsx", ">T3<", `>${NAME}<`],
  [
    "packages/client-runtime/src/threadRowPreviewThreads.ts",
    '"t3code", "T3", "blue"',
    '"my-app", "MA", "blue"',
  ],
  [
    "apps/mobile/src/features/settings/SettingsThreadRowsRouteScreen.tsx",
    /title: "t3code",(\s*projectIcon: \{ kind: "monogram", text: )"T3"([^]*?projectDisplayName: )"t3code"/u,
    'title: "my-app",$1"MA"$2"my-app"',
  ],
  [
    "apps/mobile/src/components/brandAssets.ts",
    /[^]+/u,
    'export const T3_CODE_BRAND_MARK_SOURCE = require("../../assets/z3-mark-small.png");\n',
  ],
  ["apps/mobile/app.config.ts", "connect to T3 Code servers", "connect to servers"],
  [
    "apps/server/src/provider/codexAuthCallback.raw.html",
    "<strong>T3</strong> Code",
    `<strong>${NAME}</strong>`,
  ],
  [
    "apps/server/src/project/ManagedProjectFolders.ts",
    "[T3 Code](https://t3.codes)",
    `[${NAME}](https://github.com/${REPOSITORY})`,
  ],
  [
    "packages/source-control-github/src/server/githubStackRebase.ts",
    'GIT_CONFIG_VALUE_2: "noreply@t3.codes"',
    `GIT_CONFIG_VALUE_2: "${AUTOMATION_EMAIL}"`,
  ],
];

const renameTree = (value, rename) => {
  if (typeof value === "string") return rename(value);
  if (Array.isArray(value)) return value.map((item) => renameTree(item, rename));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renameTree(item, rename)]),
    );
  return value;
};

// GT finds a translation by the hash of its English source, so a renamed source needs a new key.
const FORMATS = ["ICU", "JSX", "STRING", "I18NEXT", "MESSAGE_TREE", undefined];
async function renameCatalogs(tree, files) {
  if (files.length === 0) return;
  const { root } = tree;
  const app = NodePath.join(root, files[0].split("/").slice(0, 2).join("/"));
  const gt = ["gt-react", "gt-react-native", "gt-i18n"]
    .map((name) => NodePath.join(app, "node_modules", name))
    .find((path) => NodeFS.existsSync(path));
  if (!gt) throw new Error(`Install the dependencies of ${app} first`);
  const require = NodeModule.createRequire(NodePath.join(app, "package.json"));
  const entry = require.resolve("generaltranslation/id", {
    paths: [NodePath.dirname(NodeFS.realpathSync(gt))],
  });
  const { hashSource } = require(entry);
  const hash = (source, dataFormat) => {
    try {
      return hashSource({ source, dataFormat });
    } catch {
      return undefined;
    }
  };
  for (const english of files.filter((file) => file.endsWith("/en.json"))) {
    const folder = NodePath.posix.dirname(english);
    const keys = new Map();
    const kept = new Set();
    const source = readCatalog(NodePath.join(root, english));
    for (const [key, value] of Object.entries(source)) {
      // In some languages the company's name looks the same as "T3 tools".
      if (keepsCopy(value)) kept.add(key);
      const renamed = renameTree(value, kept.has(key) ? renameOwn : renameCopy);
      if (JSON.stringify(renamed) === JSON.stringify(value)) continue;
      const format = FORMATS.findIndex((candidate) => hash(value, candidate) === key);
      if (format === -1) throw new Error(`${english}: cannot reproduce the key ${key}`);
      keys.set(key, hash(renamed, FORMATS[format]));
    }
    for (const file of files.filter((candidate) => candidate.startsWith(`${folder}/`))) {
      const renamed = Object.entries(readCatalog(NodePath.join(root, file))).map(([key, value]) => [
        keys.get(key) ?? key,
        renameTree(value, kept.has(key) ? renameOwn : renameCopy),
      ]);
      tree.write(file, `${JSON.stringify(Object.fromEntries(renamed), null, 2)}\n`);
      // Z3's texts are in the catalog now.
      const z3 = z3Catalog(file);
      if (NodeFS.existsSync(NodePath.join(root, z3))) tree.write(z3, "{}\n");
    }
  }
}

function replaceOnce(tree, file, from, to) {
  const text = NodeFS.readFileSync(NodePath.join(tree.root, file), "utf8");
  const next = text.replace(from, to);
  if (next === text) throw new Error(`${file}: expected text not found, so upstream changed it`);
  tree.write(file, next);
}

/** The tree with every change going through one place, which can keep what was there before. */
function openTree(root, journal) {
  const keep = (file) => {
    if (!journal) return;
    const saved = NodePath.join(journal, "files", file);
    const added = NodePath.join(journal, "added", file);
    if (NodeFS.existsSync(saved) || NodeFS.existsSync(added)) return;
    const path = NodePath.join(root, file);
    const target = NodeFS.existsSync(path) ? saved : added;
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    if (target === saved) NodeFS.copyFileSync(path, saved);
    else NodeFS.writeFileSync(added, "");
  };
  return {
    root,
    remove(file) {
      keep(file);
      NodeFS.rmSync(NodePath.join(root, file), { force: true });
    },
    write(file, contents) {
      keep(file);
      NodeFS.writeFileSync(NodePath.join(root, file), contents);
    },
  };
}

const filesUnder = (folder) =>
  NodeFS.existsSync(folder)
    ? NodeFS.readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== ".DS_Store")
        .map((entry) => NodePath.relative(folder, NodePath.join(entry.parentPath, entry.name)))
    : [];

export function restore(root, journal) {
  for (const file of filesUnder(NodePath.join(journal, "files"))) {
    NodeFS.copyFileSync(NodePath.join(journal, "files", file), NodePath.join(root, file));
  }
  for (const file of filesUnder(NodePath.join(journal, "added"))) {
    NodeFS.rmSync(NodePath.join(root, file), { force: true });
  }
  NodeFS.rmSync(journal, { recursive: true });
}

/** Release archives are not git checkouts. */
function listFiles(root, folders) {
  if (NodeFS.existsSync(NodePath.join(root, ".git"))) {
    return NodeChildProcess.execFileSync("git", ["ls-files", "--", ...folders], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\n")
      .filter(Boolean);
  }
  const walk = (file) => {
    const stat = NodeFS.lstatSync(NodePath.join(root, file), { throwIfNoEntry: false });
    if (stat?.isFile()) return [file];
    if (!stat?.isDirectory() || BUILT.has(NodePath.posix.basename(file))) return [];
    return NodeFS.readdirSync(NodePath.join(root, file)).flatMap((name) => walk(`${file}/${name}`));
  };
  return folders.flatMap(walk);
}

const TILE_SIZES = {
  "apple-touch-icon.png": 180,
  "icon-192x192.png": 192,
  "icon-512x512.png": 512,
};
/** Upstream's release icons, which its packaging copies over the web app's own, as builds do `dev`. */
const PROD_ICONS = {
  "favicon.ico": "t3-black-web-favicon.ico",
  "favicon-16x16.png": "t3-black-web-favicon-16x16.png",
  "favicon-32x32.png": "t3-black-web-favicon-32x32.png",
  "apple-touch-icon.png": "t3-black-web-apple-touch-180.png",
  "icon-192x192.png": "t3-black-web-icon-192x192.png",
  "icon-512x512.png": "t3-black-web-icon-512x512.png",
};

function tile(size) {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-tile-"));
  try {
    const target = NodePath.join(folder, "icon.png");
    NodeChildProcess.execFileSync("sips", ["-z", size, size, TILE, "--out", target].map(String), {
      stdio: "ignore",
    });
    return NodeFS.readFileSync(target);
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
}

/** An .ico may hold PNGs: a 6-byte header, a 16-byte entry for each, then the images. */
function favicon(images) {
  const sizes = Object.keys(images).map(Number);
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + 16 * index;
    head.writeUInt8(size, entry);
    head.writeUInt8(size, entry + 1);
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(images[size].length, entry + 8);
    head.writeUInt32LE(offset, entry + 12);
    offset += images[size].length;
  }
  return Buffer.concat([head, ...Object.values(images)]);
}

// The paths are also used by unbranded dev builds and static React Native imports.
function copyImages(tree, folder, images) {
  for (const [name, source] of Object.entries(images)) {
    const file = NodePath.join(folder, name);
    const contents = NodeFS.readFileSync(source);
    const dest = NodePath.join(tree.root, file);
    if (NodeFS.existsSync(dest) && contents.equals(NodeFS.readFileSync(dest))) continue;
    NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
    tree.write(file, contents);
  }
}

const phoneIcon = "assets/foxnet/z3/app-icon.icon";
function writePhoneIcons(tree) {
  copyImages(tree, "apps/mobile/assets", MOBILE_IMAGES);
  copyImages(tree, "assets/foxnet/z3", { "z3-ios-1024.png": TILE });
  const dest = NodePath.join(tree.root, phoneIcon);
  const iconFiles = filesUnder(MAC_ICON);
  for (const file of filesUnder(dest)) {
    if (!iconFiles.includes(file)) tree.remove(NodePath.join(phoneIcon, file));
  }
  copyImages(
    tree,
    phoneIcon,
    Object.fromEntries(iconFiles.map((file) => [file, NodePath.join(MAC_ICON, file)])),
  );
}

async function writeWebIcons(tree) {
  for (const mark of ["z3-mark.svg", "z3-mark-small.svg"]) {
    if (!Object.hasOwn(WEB_IMAGES, mark)) tree.remove(`apps/web/public/${mark}`);
  }
  copyImages(tree, "apps/web/public", WEB_IMAGES);
  tree.write(
    "assets/prod/t3-code-for-github.png",
    NodeFS.readFileSync(NodePath.join(tree.root, "assets/prod/t3-black-web-apple-touch-180.png")),
  );
  const images = Object.fromEntries(
    Object.entries(FAVICONS).map(([size, file]) => [size, NodeFS.readFileSync(file)]),
  );
  const icons = {
    "favicon.ico": favicon(images),
    "favicon-16x16.png": images[16],
    "favicon-32x32.png": images[32],
  };
  // Browsers keep a tab icon for a long time, so another picture needs another address.
  const revision = NodeCrypto.createHash("sha256").update(icons["favicon.ico"]).digest("hex");
  replaceOnce(
    tree,
    "apps/web/index.html",
    '<link rel="icon" href="/favicon.ico" sizes="48x48" />',
    `<link rel="icon" href="/favicon.ico?v=${revision.slice(0, 8)}" sizes="16x16 32x32 48x48" />`,
  );
  // Linux release builders have the workspace image tools but no macOS sips.
  const sharp = NodeFS.existsSync("/usr/bin/sips")
    ? undefined
    : NodeModule.createRequire(NodePath.join(tree.root, "scripts/package.json"))("sharp");
  for (const [name, size] of Object.entries(TILE_SIZES)) {
    icons[name] = sharp ? await sharp(TILE).resize(size, size).png().toBuffer() : tile(size);
  }
  for (const [name, prod] of Object.entries(PROD_ICONS)) {
    for (const file of [
      `apps/web/public/${name}`,
      `assets/prod/${prod}`,
      `assets/dev/${prod.replace("t3-black", "blueprint")}`,
    ]) {
      if (!NodeFS.existsSync(NodePath.join(tree.root, file))) throw new Error(`${file} is gone`);
      tree.write(file, icons[name]);
    }
  }
}

/** Only for the public Mac app, whose source nothing else is built from. */
function prepareInstaller(tree) {
  const { root } = tree;
  // Finder shows this picture behind the app in the disk image.
  replaceOnce(
    tree,
    "apps/desktop/resources/dmg/dmg-background-latest.svg",
    /<!-- Official mark[^]*?<\/svg>/u,
    `<text x="32" y="41" fill="#303034" font-family="Helvetica" font-size="22" font-weight="700">${NAME}</text>`,
  );
  // Only the installers for Windows and Linux use these, but every build would carry them.
  for (const unused of ["installer.nsh", "linux", "dmg/dmg-background-nightly.svg"]) {
    NodeFS.rmSync(NodePath.join(root, "apps/desktop/resources", unused), { recursive: true });
  }
  replaceOnce(
    tree,
    "apps/desktop/package.json",
    /"productName": "[^"]*"/u,
    `"productName": "${NAME}"`,
  );
  for (const name of ["black-macos-1024.png", "black-universal-1024.png"]) {
    if (!NodeFS.existsSync(NodePath.join(root, "assets/prod", name))) {
      throw new Error(`assets/prod/${name} is gone`);
    }
    tree.write(`assets/prod/${name}`, tile(1024));
  }
  NodeFS.cpSync(MAC_ICON, NodePath.join(root, "apps/desktop/resources/app-icon.icon"), {
    filter: (source) => NodePath.basename(source) !== ".DS_Store",
    recursive: true,
  });
}

const isBranded = (root) =>
  !NodeFS.readFileSync(NodePath.join(root, DISTRIBUTION), "utf8").includes("= null as Dist");

export async function brand(
  root,
  target,
  {
    version,
    upstreamVersion = version,
    serverPublicKey,
    serverInstaller,
    journal,
    sourceCommit,
  } = {},
) {
  if (!Object.hasOwn(APPS, target)) throw new Error(`No Z3 build is called ${target}`);
  if (isBranded(root)) throw new Error(`${root} is already ${NAME}`);
  const tree = openTree(root, journal);
  const folders = [...APPS[target], "packages"];
  const files = listFiles(root, folders).filter(
    (file) => !SKIP.some((pattern) => pattern.test(file)),
  );
  if (target === "installer") prepareInstaller(tree);
  for (const [file, from, to] of FIXES) {
    if (folders.some((folder) => file.startsWith(`${folder}/`))) replaceOnce(tree, file, from, to);
  }
  if (!FEATURES[target].includes("feedback")) {
    // Agents would send reports about this app to the T3 team.
    replaceOnce(
      tree,
      "packages/contracts/src/settings.ts",
      'Schema.withDecodingDefaultKey(Effect.succeed("on-request" as const)),',
      'Schema.withDecodingDefaultKey(Effect.succeed("off" as const)),',
    );
  }
  const wrapped = "apps/mobile/src/features/wrapped/wrappedWebBundle.generated.json";
  if (target === "mobile" && !FEATURES[target].includes("wrapped")) {
    // A whole web page about a year in T3 Code, which nothing opens.
    tree.write(wrapped, JSON.stringify({ js: "", css: "", translations: {} }));
  }
  for (const file of files.filter((name) => TEXT.test(name) || OWN_TEXT.test(name))) {
    const path = NodePath.join(root, file);
    if (!NodeFS.lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const text = NodeFS.readFileSync(path, "utf8");
    const renamed = brandIdentity(file, OWN_TEXT.test(file) ? renameOwn(text) : renameSource(text));
    if (renamed !== text) tree.write(file, renamed);
  }
  await renameCatalogs(
    tree,
    files.filter((file) => CATALOG.test(file)),
  );
  if (folders.includes("apps/web")) await writeWebIcons(tree);

  if (target === "mobile") {
    writePhoneIcons(tree);
    replaceOnce(
      tree,
      "packages/client-runtime/src/appCommit.ts",
      "github.com/pingdotgg/t3code/commit/",
      `github.com/${REPOSITORY}/commit/`,
    );
    // Metro sees the local artwork commit. About should link to its published parent.
    if (sourceCommit) {
      replaceOnce(
        tree,
        "apps/mobile/src/features/settings/SettingsAboutRouteScreen.tsx",
        'import { commit } from "@t3tools/mobile-build-info";',
        `const commit = ${JSON.stringify(sourceCommit.slice(0, 9))};`,
      );
    }
  }

  if (DESKTOP_FEED) {
    // The shared download page serves the menu, recovery screen, sidebar and web app.
    replaceOnce(
      tree,
      DISTRIBUTION,
      "`https://github.com/${distribution.repository}/releases`",
      () => JSON.stringify(DESKTOP_FEED),
    );
    if (folders.includes("apps/web")) {
      // A generic feed has a download page, with no per-version GitHub tags.
      const updates = "apps/web/src/components/desktopUpdate.logic.ts";
      replaceOnce(
        tree,
        updates,
        "import { distribution }",
        "import { distribution, distributionReleasesUrl }",
      );
      replaceOnce(
        tree,
        updates,
        "return `https://github.com/${releaseRepository}/releases`;",
        "return distributionReleasesUrl ?? `https://github.com/${releaseRepository}/releases`;",
      );
      replaceOnce(
        tree,
        updates,
        "`${desktopReleaseRepositoryUrl(repository)}/tag/v${encodeURIComponent(normalizedVersion)}`",
        "desktopReleaseRepositoryUrl(repository)",
      );
    }
    if (target === "installer") {
      // Pin latest explicitly: electron-builder otherwise infers "z3" from the version.
      const feed = { provider: "generic", url: DESKTOP_FEED, channel: "latest" };
      replaceOnce(
        tree,
        "scripts/build-desktop-artifact.ts",
        "const publishConfig = yield* resolveGitHubPublishConfig(updateChannel);",
        () => `const publishConfig = mockUpdates ? undefined : ${JSON.stringify(feed)};`,
      );
    }
  }

  // Written last, so the notice keeps T3 Code's name.
  const distribution = {
    name: NAME,
    version,
    upstreamVersion,
    repository: REPOSITORY,
    appId: APP_ID,
    linkScheme: LINK_SCHEME,
    homeFolder: `${LINK_SCHEME}-app`,
    profileFolder: LINK_SCHEME,
    notice: NOTICE,
    stores: STORES,
    ...(serverPublicKey ? { serverPublicKey } : {}),
    ...(serverInstaller ? { serverInstaller } : {}),
    features: FEATURES[target],
  };
  replaceOnce(
    tree,
    DISTRIBUTION,
    "null as Distribution | null;",
    `${JSON.stringify(distribution, null, 2)} as Distribution | null;`,
  );
}

/** A checkout stays clean and its branch untouched: the change is a commit on a detached HEAD. */
async function brandCheckout(root, target, options) {
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  if (git("status", "--porcelain", "--untracked-files=no")) {
    throw new Error(`${root} has uncommitted work`);
  }
  const start = git("rev-parse", "HEAD");
  const branch = git("branch", "--show-current");
  git("checkout", "--quiet", "--detach");
  try {
    await brand(root, target, { ...options, sourceCommit: start });
    if (target === "mobile") git("add", "--", phoneIcon);
    const author = ["-c", `user.name=${NAME}`, "-c", `user.email=${AUTOMATION_EMAIL}`];
    git(
      ...author,
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-am",
      `${NAME}'s name and artwork (generated)\n\nBranding: ${DIGEST}`,
    );
  } catch (error) {
    // The tree was clean, so this drops only what the step wrote.
    git("reset", "--quiet", "--hard", start);
    if (branch) git("checkout", "--quiet", branch);
    throw error;
  }
  if (branch) console.log(`${root}: detached from ${branch}, which is unchanged`);
}

if (
  process.argv[1] &&
  NodeFS.realpathSync(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const { values, positionals } = NodeUtil.parseArgs({
    allowPositionals: true,
    options: {
      version: { type: "string" },
      journal: { type: "string" },
      commit: { type: "boolean", default: false },
    },
  });
  const [target, folder] = positionals;
  if (!folder) {
    console.error(`usage:
  brand.mjs <installer|standalone|web|desktop|server|mobile> <tree> [--version V] [--journal DIR]
  brand.mjs restore <tree> --journal DIR   undo a run that kept a journal
  brand.mjs mobile <tree> --commit         for a git checkout: detach it and commit there
"desktop" is the client of the app beside T3 Code; z3/desktop does the rest of that app.`);
    process.exit(2);
  }
  const root = NodePath.resolve(folder);
  if (target === "restore") {
    restore(root, values.journal);
  } else if (values.commit && isBranded(root)) {
    const saved = NodeChildProcess.execFileSync(
      "git",
      ["log", "-1", "--format=%(trailers:key=Branding,valueonly)"],
      { cwd: root, encoding: "utf8" },
    ).trim();
    if (saved !== DIGEST) throw new Error("Branding changed. Prepare a clean phone tree again.");
    console.log(`${root}: already ${NAME}`);
  } else {
    const version =
      values.version ??
      JSON.parse(NodeFS.readFileSync(NodePath.join(root, "apps/server/package.json"), "utf8"))
        .version;
    const run = values.commit ? brandCheckout : brand;
    await run(root, target, { version, journal: values.journal });
    console.log(`${root}: ${NAME} (${target})`);
  }
}
