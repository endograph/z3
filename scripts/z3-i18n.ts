#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a synchronous wrapper around one GT run.
// `gt generate` for a fork: upstream's catalogs in src/i18n/translations are only read, and what Z3
// adds, changes or no longer uses goes to src/i18n/translations-z3. Run it in an app's folder;
// `--check` writes nothing and fails when there is something to do. See docs/internals/z3.md#z3s-own-texts.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { Z3Translations } from "../packages/client-runtime/src/z3Translations.ts";
import { vitePlusCommand } from "./check-changed-command.ts";

type Catalog = Record<string, unknown>;

const UPSTREAM = "src/i18n/translations";
const Z3 = "src/i18n/translations-z3";
const checking = process.argv.includes("--check");
const { defaultLocale, locales, ...config } = JSON.parse(
  NodeFS.readFileSync("gt.config.json", "utf8"),
) as { defaultLocale: string; locales: string[]; files: unknown };

const same = NodeUtil.isDeepStrictEqual;
const show = (text: unknown) => {
  const line = typeof text === "string" ? text : JSON.stringify(text);
  return JSON.stringify(line.length > 100 ? `${line.slice(0, 100)}…` : line);
};
const readJson = <T>(file: string, missing: T): T =>
  NodeFS.existsSync(file) ? JSON.parse(NodeFS.readFileSync(file, "utf8")) : missing;
const git = (...args: string[]) =>
  NodeChildProcess.spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** Every text in the source, by its key. GT stops here when it cannot read a file. */
function sourceTexts(): Catalog {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-i18n-"));
  try {
    const configFile = NodePath.join(folder, "gt.config.json");
    const files = { gt: { output: `${folder}/[locale].json` } };
    NodeFS.writeFileSync(
      configFile,
      JSON.stringify({ ...config, defaultLocale, locales: [], files }),
    );
    const gt = NodeChildProcess.spawnSync(
      process.execPath,
      ["node_modules/gt/bin/main.js", "generate", "--source-only", "--config", configFile],
      { encoding: "utf8" },
    );
    const file = NodePath.join(folder, `${defaultLocale}.json`);
    if (gt.status !== 0 || !NodeFS.existsSync(file)) {
      console.error(gt.stdout, gt.stderr);
      process.exit(1);
    }
    return readJson(file, {});
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
}

function catalogAt(version: string, locale: string): Catalog {
  const shown = git("show", `${version}:./${UPSTREAM}/${locale}.json`);
  return shown.status === 0 ? JSON.parse(shown.stdout) : {};
}

/** Where upstream last had each key, so that Z3 does not translate what upstream drops again. */
function lastVersions(keys: ReadonlyArray<string>): Map<string, string> {
  const versions = new Map<string, string>();
  let missing = keys;
  let version = "HEAD";
  while (missing.length > 0) {
    const catalog = catalogAt(version, defaultLocale);
    const found = missing.filter((key) => key in catalog);
    for (const key of found) versions.set(key, version);
    if (found.length === 0 && version !== "HEAD") break;
    missing = missing.filter((key) => !(key in catalog));
    // One walk through the history for all keys: most often they are new, and it finds nothing.
    const texts = `"(${missing.join("|")})"`;
    const file = `./${UPSTREAM}/${defaultLocale}.json`;
    const removal =
      missing.length > 0 &&
      git("log", "-1", "--format=%H", "--pickaxe-regex", `-S${texts}`, "--", file).stdout.trim();
    if (!removal) break;
    version = `${removal}^`;
  }
  return versions;
}

/** Upstream's files that were edited here. Nothing is known without upstream's branch, as in CI. */
function editedUpstreamFiles(): string[] {
  // While an update is being merged, the files may already be the new ones.
  const bases = ["HEAD", "MERGE_HEAD"].flatMap((ref) => {
    const base = git("merge-base", ref, "upstream/main");
    return base.status === 0 ? [base.stdout.trim()] : [];
  });
  const edited = bases.map((base) =>
    git("diff", "--name-only", "--relative", base, "--", UPSTREAM)
      .stdout.split("\n")
      .filter(Boolean),
  );
  return edited.toSorted((left, right) => left.length - right.length)[0] ?? [];
}

const source = sourceTexts();
const upstreamEnglish = readJson<Catalog>(`${UPSTREAM}/${defaultLocale}.json`, {});
/** What `generate` settles by itself, and what a person has to decide. */
const changes = new Map<string, Set<string>>();
const decisions: string[] = [];
const note = (reason: string, line: string) =>
  changes.set(reason, (changes.get(reason) ?? new Set()).add(line));

const ours = readJson<Z3Translations>(`${Z3}/${defaultLocale}.json`, {}).added ?? {};
const versions = lastVersions(
  Object.keys(source).filter((key) => !(key in upstreamEnglish) && !(key in ours)),
);

const outdated: Array<[file: string, contents: Z3Translations]> = [];
for (const locale of [defaultLocale, ...locales]) {
  const upstream = readJson<Catalog>(`${UPSTREAM}/${locale}.json`, {});
  const file = `${Z3}/${locale}.json`;
  const saved = readJson<Z3Translations>(file, {});
  const { added = {}, changed = {}, removed = [] } = saved;

  const before: Catalog = {};
  for (const version of new Set(versions.values())) {
    const catalog = catalogAt(version, locale);
    for (const [key, last] of versions) if (last === version) before[key] = catalog[key];
  }

  const nextAdded: Catalog = {};
  const nextChanged: Record<string, { upstream: unknown; z3: unknown }> = {};
  for (const [key, english] of Object.entries(source)) {
    const override = changed[key];
    if (key in upstream) {
      if (override && !same(override.z3, upstream[key])) {
        nextChanged[key] = override;
        if (!same(override.upstream, upstream[key])) {
          decisions.push(
            `${file}: upstream changed a text that Z3 replaces, ${key}\n    was ${show(override.upstream)}\n    now ${show(upstream[key])}\n    Z3  ${show(override.z3)}\n    Delete the entry to take upstream's, or put upstream's new text in its "upstream" to keep Z3's.`,
          );
        }
      } else if (override) {
        note("Upstream now has the same text as Z3's replacement", show(english));
      }
      if (key in added) {
        note("Upstream now has a text that Z3 had added, so upstream's is used", show(english));
        if (!same(added[key], upstream[key])) {
          note(
            "Its translation differs from Z3's",
            `${locale}: ${show(added[key])} becomes ${show(upstream[key])}`,
          );
        }
      }
    } else if (key in added) {
      nextAdded[key] = added[key];
    } else if (override) {
      nextAdded[key] = override.z3;
      note("Upstream removed a text that Z3 uses with its own translation", show(english));
    } else {
      nextAdded[key] = before[key] ?? english;
      note(
        key in before
          ? "Upstream no longer has a text that Z3 uses, so Z3 keeps it and its translations"
          : "New text, to be translated",
        show(english),
      );
    }
  }
  for (const key of [...Object.keys(added), ...Object.keys(changed)]) {
    if (!(key in source)) {
      note("Z3 no longer uses its text", show(added[key] ?? changed[key]?.z3));
    }
  }
  const nextRemoved = Object.keys(upstream).filter((key) => !(key in source));
  for (const key of nextRemoved) {
    if (!removed.includes(key)) note("Z3 does not use upstream's text", show(upstream[key]));
  }
  for (const key of removed) {
    if (key in source) note("Z3 uses upstream's text again", show(source[key]));
    else if (!(key in upstream)) note("Upstream also removed a text that Z3 does not use", key);
  }

  // Sorted, so that a text moving to another source file changes nothing here.
  const sorted = <T>(entries: Record<string, T>) =>
    Object.fromEntries(Object.entries(entries).toSorted(([a], [b]) => (a < b ? -1 : 1)));
  const next = {
    added: sorted(nextAdded),
    changed: sorted(nextChanged),
    removed: nextRemoved.toSorted(),
  };
  if (!same({ added, changed, removed }, next)) outdated.push([file, next]);
}

const edited = editedUpstreamFiles();
if (edited.length > 0) {
  decisions.push(
    `Upstream's catalogs were edited: ${edited.join(", ")}\n    Restore them with \`git checkout "$(git merge-base HEAD upstream/main)" -- ${UPSTREAM}\` and put Z3's texts in ${Z3}.`,
  );
}

for (const [reason, texts] of changes) {
  console.error(`${reason}:\n${[...texts].map((text) => `  ${text}`).join("\n")}`);
}
if (outdated.length > 0 && !checking) {
  NodeFS.mkdirSync(Z3, { recursive: true });
  for (const [file, next] of outdated) {
    NodeFS.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  }
  const [command, args] = vitePlusCommand(["fmt", ...outdated.map(([file]) => file)]);
  NodeChildProcess.execFileSync(command, args, { stdio: "inherit" });
}
console.error(
  outdated.length === 0
    ? "Z3's translation files are up to date."
    : `${checking ? "Out of date" : "Saved"}: ${outdated.length} files in ${Z3}`,
);
if (decisions.length > 0) console.error(`\nTo decide by hand:\n- ${decisions.join("\n- ")}`);
process.exitCode = decisions.length > 0 || (checking && outdated.length > 0) ? 1 : 0;
