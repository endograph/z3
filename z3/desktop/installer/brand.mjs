// Turn a clean clone of this repository into the source of Z3's public desktop app: write
// packages/shared/src/distribution.ts, replace T3 Code's name in what people read, and swap the
// icons. TRADEMARK.md asks forks for this. Only build.mjs runs it, never on a working checkout.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

export const NAME = "Z3";
export const REPOSITORY = "rt2zz/z3";
const NOTICE =
  "Z3 is an unofficial fork of T3 Code. It is not made, endorsed or supported by T3 Tools Inc.";

const ROOTS = ["apps/web", "apps/desktop", "apps/server", "packages"];
const FILES = ["scripts/build-desktop-artifact.ts"];
const TEXT = /\.(?:ts|tsx|js|mjs|cjs|html|css|svg|webmanifest|template)$/u;
const CATALOG = /^apps\/(?:web|desktop)\/src\/i18n\/translations\/[\w-]+\.json$/u;
const SKIP = [
  /\.test\.|\.testkit\.|\/testkit\/|\/testing\/|\/fixtures\//u,
  /^packages\/mobile/u,
  /^apps\/server\/src\/policy\//u,
  // About T3 Code's own issue tracker.
  /^apps\/server\/src\/triage\//u,
];

// Services and companies keep their own names.
const OTHERS = "Connect\\b|Chat\\b|Tools\\b|[Tt]eam\\b|Stack\\b|Discord\\b";
// JSX text may wrap between the words.
const PROSE = new RegExp(
  `\\bT3(?:(?:-|\\s+)Code\\b(?: \\((?:Alpha|Beta|Nightly)\\))?|(?=\\s+(?!${OTHERS})[a-zA-Z]|['’.,;:!?)]))`,
  "gu",
);
const CATALOG_PROSE = new RegExp(
  `(?<![\\w-])T3(?:[ -]Code(?![A-Za-z])(?: \\((?:Alpha|Beta|Nightly)\\))?|(?![\\w])(?![ -](?:${OTHERS.replace("Tools\\b|", "")})))`,
  "gu",
);
const HOLE = "\u0000";
const KEEP = new RegExp(
  [
    // A translator's hint is part of its string's key, and nobody else reads it.
    '\\bcontext(?:=|: )"[^"]*"',
    // T3 Code on other machines, or an agent, compares these exact strings with ours.
    '"T3 Code · "',
    '"T3 Code \\(background compaction\\)"',
    'CODEX_CLIENT_NAME = "T3 Code"',
    // The author of hidden commits that keep a thread's history.
    'GIT_(?:AUTHOR|COMMITTER)_NAME: "T3 Code"',
  ].join("|"),
  "gu",
);
export const renameSource = (text) => {
  const kept = text.match(KEEP) ?? [];
  return text
    .replace(KEEP, HOLE)
    .replace(PROSE, NAME)
    .replaceAll("T3%20Code", NAME)
    .split(HOLE)
    .map((part, index) => part + (kept[index] ?? ""))
    .join("");
};
export const renameCopy = (text) => text.replace(CATALOG_PROSE, NAME);

const renameTree = (value) => {
  if (typeof value === "string") return renameCopy(value);
  if (Array.isArray(value)) return value.map(renameTree);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renameTree(item)]));
  return value;
};

// GT finds a translation by the hash of its English source, so a renamed source needs a new key.
const FORMATS = ["ICU", "JSX", "STRING", "I18NEXT", "MESSAGE_TREE", undefined];
async function renameCatalogs(root, files) {
  const require = NodeModule.createRequire(NodePath.join(root, "apps/web/package.json"));
  const entry = require.resolve("generaltranslation/id", {
    paths: [
      NodePath.dirname(NodeFS.realpathSync(NodePath.join(root, "apps/web/node_modules/gt-react"))),
    ],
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
    const source = JSON.parse(NodeFS.readFileSync(NodePath.join(root, english), "utf8"));
    for (const [key, value] of Object.entries(source)) {
      // The company. In some languages its name looks the same as "T3 tools".
      if (/T3 Tools\b/u.test(JSON.stringify(value))) {
        kept.add(key);
        continue;
      }
      const renamed = renameTree(value);
      if (JSON.stringify(renamed) === JSON.stringify(value)) continue;
      const format = FORMATS.findIndex((candidate) => hash(value, candidate) === key);
      if (format === -1) throw new Error(`${english}: cannot reproduce the key ${key}`);
      keys.set(key, hash(renamed, FORMATS[format]));
    }
    for (const file of files.filter((candidate) => candidate.startsWith(`${folder}/`))) {
      const path = NodePath.join(root, file);
      const catalog = JSON.parse(NodeFS.readFileSync(path, "utf8"));
      const renamed = Object.entries(catalog).map(([key, value]) => [
        keys.get(key) ?? key,
        kept.has(key) ? value : renameTree(value),
      ]);
      NodeFS.writeFileSync(path, `${JSON.stringify(Object.fromEntries(renamed), null, 2)}\n`);
    }
  }
}

function replaceOnce(root, file, from, to) {
  const path = NodePath.join(root, file);
  const text = NodeFS.readFileSync(path, "utf8");
  const next = text.replace(from, to);
  if (next === text) throw new Error(`${file}: expected text not found, so upstream changed it`);
  NodeFS.writeFileSync(path, next);
}

function writeIcons(root) {
  const source = NodePath.join(root, "assets/foxnet/z3/z3-ios-1024.png");
  const resize = (size, target) =>
    NodeChildProcess.execFileSync("sips", ["-z", size, size, source, "--out", target].map(String), {
      stdio: "ignore",
    });
  const prod = (name) => NodePath.join(root, "assets/prod", name);
  const web = {
    "t3-black-web-favicon-16x16.png": 16,
    "t3-black-web-favicon-32x32.png": 32,
    "t3-black-web-apple-touch-180.png": 180,
    "t3-black-web-icon-192x192.png": 192,
    "t3-black-web-icon-512x512.png": 512,
    "black-macos-1024.png": 1024,
    "black-universal-1024.png": 1024,
  };
  for (const [name, size] of Object.entries(web)) {
    if (!NodeFS.existsSync(prod(name))) throw new Error(`assets/prod/${name} is gone`);
    resize(size, prod(name));
  }
  // An .ico may hold one PNG: a 6-byte header, one 16-byte entry, then the image.
  const image = NodePath.join(root, "favicon-48.png");
  resize(48, image);
  const png = NodeFS.readFileSync(image);
  NodeFS.rmSync(image);
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head.writeUInt8(48, 6);
  head.writeUInt8(48, 7);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  NodeFS.writeFileSync(prod("t3-black-web-favicon.ico"), Buffer.concat([head, png]));
  NodeFS.cpSync(
    NodePath.join(root, "assets/foxnet/z3/app-icon.icon"),
    NodePath.join(root, "apps/desktop/resources/app-icon.icon"),
    { recursive: true },
  );
}

export async function brand(root, { version, upstreamVersion }) {
  const files = NodeChildProcess.execFileSync("git", ["ls-files", "--", ...ROOTS, ...FILES], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter((file) => file && !SKIP.some((pattern) => pattern.test(file)));

  // Finder shows this picture behind the app in the disk image.
  replaceOnce(
    root,
    "apps/desktop/resources/dmg/dmg-background-latest.svg",
    /<!-- Official mark[^]*?<\/svg>/u,
    `<text x="32" y="41" fill="#303034" font-family="Helvetica" font-size="22" font-weight="700">${NAME}</text>`,
  );
  // Agents would send reports about this app to the T3 team.
  replaceOnce(
    root,
    "packages/contracts/src/settings.ts",
    'Schema.withDecodingDefaultKey(Effect.succeed("on-request" as const)),',
    'Schema.withDecodingDefaultKey(Effect.succeed("off" as const)),',
  );
  // The button that asks an agent to update the machines of Z3's own developer. The build fails if
  // the sidebar starts to import more than this.
  NodeFS.writeFileSync(
    NodePath.join(root, "apps/web/src/components/sidebar/foxnetReup.ts"),
    `export const useFoxnetReupTask = () => null;
export const shouldRequestFoxnetReup = (_: unknown) => false;
export const foxnetReupTooltip = (_: unknown) => "";
export const foxnetReupConfirmationMessage = (_: unknown) => "";
`,
  );
  replaceOnce(
    root,
    "apps/web/src/components/sidebar/SidebarUpdatePill.tsx",
    /"An agent picked it up[^"]*"\s*: "Sent to[^"]*"/u,
    '"" : ""',
  );
  replaceOnce(
    root,
    "apps/server/src/project/ManagedProjectFolders.ts",
    "[T3 Code](https://t3.codes)",
    `[${NAME}](https://github.com/${REPOSITORY})`,
  );
  // Only the installers for Windows and Linux use these, but every build would carry them.
  for (const unused of ["installer.nsh", "linux", "dmg/dmg-background-nightly.svg"]) {
    NodeFS.rmSync(NodePath.join(root, "apps/desktop/resources", unused), { recursive: true });
  }
  replaceOnce(
    root,
    "apps/desktop/package.json",
    /"productName": "[^"]*"/u,
    `"productName": "${NAME}"`,
  );

  for (const file of files.filter((candidate) => TEXT.test(candidate))) {
    const path = NodePath.join(root, file);
    if (!NodeFS.lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const text = NodeFS.readFileSync(path, "utf8");
    const renamed = renameSource(text);
    if (renamed !== text) NodeFS.writeFileSync(path, renamed);
  }
  await renameCatalogs(
    root,
    files.filter((file) => CATALOG.test(file)),
  );
  writeIcons(root);

  // Written last, so the notice keeps T3 Code's name.
  const distribution = {
    name: NAME,
    version,
    upstreamVersion,
    repository: REPOSITORY,
    appId: "codes.foxnet.z3",
    linkScheme: "z3",
    homeFolder: "z3-app",
    profileFolder: "z3",
    notice: NOTICE,
  };
  replaceOnce(
    root,
    "packages/shared/src/distribution.ts",
    "null as Distribution | null;",
    `${JSON.stringify(distribution, null, 2)} as Distribution | null;`,
  );
}
