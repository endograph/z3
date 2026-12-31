#!/usr/bin/env node
// Look for T3 Code's name and artwork, and for names Z3 took from others, in what a build made.
// Only reads.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { readCatalog } from "./catalogs.mjs";
import { FAVICONS, FEATURES, LINK_SCHEME, NAME, NOTICE, WEB_IMAGES } from "./config.mjs";
import { keepsCopy } from "./rename.mjs";

const REPO = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../..");
const TEXT = /\.(?:js|mjs|cjs|html|css|json|svg|webmanifest)$/u;
// The app's JavaScript, and in an iPhone app also its program and permission texts.
const BYTECODE = /\.jsbundle$|^(?:\w+|Info\.plist)$/u;
// Built from sources the brand step leaves alone: managed policies, and the unlisted triage command.
const SKIP = /(?:^|\/)(?:node_modules\/|(?:policy|triageSession)-[\w-]+\.mjs$)/u;
const LEFT = /T3[ -]Code|T3%20Code|(?<![\w-])T3 (?:threads?|tools|system|server|app)\b/gu;
const DOT = "(?:·|\\\\u00B7|\\\\xB7)";

// Each has to match around the place where the name was found.
const ALLOWED = [
  /T3 Code for GitHub/gu,
  // Names, titles and signatures that other programs compare with. See KEEP in rename.mjs.
  new RegExp(`["'\`]T3 Code ${DOT} ["'\`]`, "gu"),
  /T3 Code \(background compaction\)/gu,
  /GIT_(?:AUTHOR|COMMITTER)_NAME:\s*["'`]T3 Code["'`]/gu,
  /\[T3 Code (?:\$\{|["'`])/gu,
  /T3 Code \((?:Alpha|Dev)\)["'`]/gu,
  /(?:Movies|Pictures)\/T3 Code/gu,
  // A translator's hint.
  /\bcontext:\s*(["'`])(?:(?!\1).)*T3 /gu,
];

// Names that belong to others, or that Z3 must not claim.
const OVERDONE = [
  [`${NAME} for GitHub`, "the GitHub app is called T3 Code for GitHub"],
  [`${NAME} (?:Connect|Chat|Tools|[Aa]ccount)\\b`, "a T3 service or company took Z3's name"],
  [`["“„«「]\\s?${NAME} ${DOT} …`, "linked machines are listed as T3 Code · …"],
  [`["'\`]${NAME} ${DOT} ["'\`]`, "linked machines are listed as T3 Code · …"],
  [`fork of ${NAME}`, "the notice lost T3 Code's name"],
  [`${NAME} Code\\b|<strong>T3</strong>`, "half a name was replaced"],
].map(([pattern, reason]) => [new RegExp(pattern, "gu"), reason]);

const UPSTREAM_ART = /\.(?:png|ico)$/u;
const hash = (contents) => NodeCrypto.createHash("sha256").update(contents).digest("hex");
const walk = (folder) =>
  NodeFS.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => NodePath.join(entry.parentPath, entry.name));

/** Every translation of a sentence about T3 Code itself, or with a T3 name at its end. */
function keptCopy(source) {
  const kept = new Set();
  const collect = (value) => {
    if (typeof value === "string") {
      if (/T3(?:[ -]Code|$)/u.test(value)) {
        kept.add(value);
        kept.add(JSON.stringify(value).slice(1, -1));
      }
    } else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  for (const app of ["web", "desktop", "mobile"]) {
    const folder = NodePath.join(source, `apps/${app}/src/i18n/translations`);
    if (!NodeFS.existsSync(folder)) continue;
    const read = (name) => readCatalog(NodePath.join(folder, name));
    const keys = Object.entries(read("en.json"))
      .filter(([, value]) => keepsCopy(value))
      .map(([key]) => key);
    for (const name of NodeFS.readdirSync(folder)) {
      const catalog = read(name);
      for (const key of keys) collect(catalog[key]);
    }
  }
  return [...kept, NOTICE];
}

function textProblems(text, kept) {
  const problems = [];
  const around = (at) => JSON.stringify(text.slice(Math.max(0, at - 40), at + 50));
  // Codex and its servers know this app by the name in this variable.
  const codex = /CODEX_INTERNAL_ORIGINATOR_OVERRIDE:\s*([\w$]+)/u.exec(text)?.[1];
  for (const { index, 0: found } of text.matchAll(LEFT)) {
    const near = text.slice(Math.max(0, index - 120), index + 40);
    const offset = Math.min(index, 120);
    const allowed =
      ALLOWED.some((pattern) =>
        [...near.matchAll(pattern)].some(
          (match) => match.index <= offset && match.index + match[0].length > offset,
        ),
      ) ||
      (codex && text.slice(0, index).trimEnd().endsWith(`${codex}=\``)) ||
      kept.some((copy) => {
        // Bytecode has the strings back to back: "… de T3" and then " Code · …".
        if (copy.endsWith("T3")) return text.startsWith(copy, index + 2 - copy.length);
        for (let at = copy.indexOf(found); at !== -1; at = copy.indexOf(found, at + 1)) {
          if (index >= at && text.startsWith(copy, index - at)) return true;
        }
        return false;
      });
    if (!allowed) problems.push(`still says ${found}: ${around(index)}`);
  }
  for (const [pattern, reason] of OVERDONE) {
    for (const { index } of text.matchAll(pattern)) problems.push(`${reason}: ${around(index)}`);
  }
  return problems;
}

/** Hermes keeps plain strings as bytes and the others as UTF-16, at any address. */
const decode = (file, contents) =>
  BYTECODE.test(file)
    ? [
        contents.toString("latin1"),
        contents.toString("utf16le"),
        contents.subarray(1).toString("utf16le"),
      ]
    : [contents.toString("utf8")];

export function check(target, output, source = REPO) {
  if (!Object.hasOwn(FEATURES, target)) throw new Error(`No ${NAME} build is called ${target}`);
  const problems = [];
  const kept = keptCopy(source);
  // From this checkout: the built tree has Z3's artwork under the same names.
  const upstreamArt = new Map(
    ["assets/prod", "assets/nightly", "assets/dev", "apps/web/public"]
      .map((folder) => NodePath.join(REPO, folder))
      .filter((folder) => NodeFS.existsSync(folder))
      .flatMap(walk)
      .filter((file) => UPSTREAM_ART.test(file))
      .map((file) => [hash(NodeFS.readFileSync(file)), NodePath.basename(file)]),
  );
  let noticed = false;
  for (const file of walk(output)) {
    const name = NodePath.relative(output, file).split(NodePath.sep).join("/");
    if (SKIP.test(name)) continue;
    if (UPSTREAM_ART.test(name)) {
      const art = upstreamArt.get(hash(NodeFS.readFileSync(file)));
      // GitHub shows this one for T3 Code's own app.
      if (art && !NodePath.basename(name).startsWith("t3-code-for-github")) {
        problems.push(`${name}: is T3 Code's ${art}`);
      }
      continue;
    }
    if (!TEXT.test(name) && !BYTECODE.test(name)) continue;
    for (const text of decode(name, NodeFS.readFileSync(file))) {
      noticed ||= text.includes(NOTICE);
      problems.push(...textProblems(text, kept).map((problem) => `${name}: ${problem}`));
    }
  }
  if (!noticed) problems.push("the notice that this is an unofficial fork is missing");

  const page = NodePath.join(output, "index.html");
  if (target !== "server" && target !== "mobile" && NodeFS.existsSync(page)) {
    const html = NodeFS.readFileSync(page, "utf8");
    if (!html.includes(`src="/${LINK_SCHEME}-mark.svg"`))
      problems.push("index.html: no brand mark while loading");
    if (!html.includes(`<title>${NAME}</title>`)) problems.push(`index.html: not titled ${NAME}`);
    if (!/href="\/favicon\.ico\?v=\w+"/u.test(html)) {
      problems.push(
        "index.html: the tab icon's address has no version, so browsers keep the old one",
      );
    }
    const favicon = NodeFS.readFileSync(NodePath.join(output, "favicon.ico"));
    for (const [size, file] of Object.entries(FAVICONS)) {
      if (!favicon.includes(NodeFS.readFileSync(file))) {
        problems.push(`favicon.ico: not ${NAME}'s transparent icon at ${size} pixels`);
      }
    }
    for (const mark of Object.keys(WEB_IMAGES)) {
      const file = NodePath.join(output, mark);
      if (
        !NodeFS.existsSync(file) ||
        !NodeFS.readFileSync(file).equals(NodeFS.readFileSync(WEB_IMAGES[mark]))
      ) {
        problems.push(`${mark} is missing or has the wrong artwork`);
      }
    }
  }
  return problems;
}

if (
  process.argv[1] &&
  NodeFS.realpathSync(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const { values, positionals } = NodeUtil.parseArgs({
    allowPositionals: true,
    options: { source: { type: "string", default: REPO } },
  });
  const [target, output] = positionals;
  if (!output) {
    console.error(`usage: check.mjs <installer|web|desktop|server|mobile> <built folder> [--source TREE]
--source is the tree that was built, if not this checkout. Its translations say which sentences are
about T3 Code itself.`);
    process.exit(2);
  }
  const problems = check(target, output, values.source);
  if (problems.length > 0) {
    console.error(`${output}: T3 Code's branding is not right:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`${output}: no leftover T3 Code names or icons`);
}
