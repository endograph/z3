// Which mentions of T3 Code become Z3, and in a build with another name, which ones of Z3 become
// that. Pure text rules, shared by the build step and its check.
import { ARTIFACT, IS_DEFAULT, NAME } from "./config.mjs";

// Services and companies keep their own names.
const OTHERS = "Connect\\b|Chat\\b|Tools\\b|[Tt]eam\\b|Stack\\b|Discord\\b";
// JSX text may wrap between the words, and a string may start a line with an escaped newline.
const PROSE = new RegExp(
  `(?:\\b|(?<=\\\\n))T3(?:(?:-|\\s+)Code\\b(?: \\((?:Alpha|Beta|Nightly)\\))?|(?=\\s+(?!${OTHERS})[a-zA-Z]|['’.,;:!?)]))`,
  "gu",
);
const CATALOG_PROSE = new RegExp(
  `(?<![\\w-])T3(?:[ -]Code(?![A-Za-z])(?: \\((?:Alpha|Beta|Nightly)\\))?|(?![\\w])(?![ -](?:${OTHERS.replace("Tools\\b|", "")})))`,
  "gu",
);
// Z3's own texts name Z3, so its own build keeps them as they are. Not in a URL, a file name or
// base64, and one pass finds both names, so a new name that contains Z3 is not renamed again.
const OWN = "(?<![\\w+/=.-])Z3(?![\\w+/=])";
const COPY_NAMES = new RegExp(`${CATALOG_PROSE.source}|${OWN}`, "gu");
// What an app calls its device, which has to stay one word.
const DEVICE = '(?<=")Z3(?=-(?:Desktop|Mobile|Web)")';
const SOURCE_NAMES = new RegExp(`(?<device>${DEVICE})|${PROSE.source}|${OWN}`, "gu");
// Text about T3 Code itself, also in the catalogs, where a translation keeps it too.
const KEEP_COPY = [
  // A real app, installed from its own page.
  "T3 Code for GitHub",
  // The name a linked machine's session has in the other machine's list.
  '"T3 Code · …"',
  // Who receives what these describe.
  "T3 Code collects",
  "product usage data T3 Code",
  "T3 Code team",
  "About T3 Code > Diagnostics",
  "T3 feedback",
  "T3 [Aa]ccount",
  // The phone app that T3 Connect can send notifications to.
  "Install T3 Code on your phone",
];
const KEEP = new RegExp(
  [
    ...KEEP_COPY,
    // A display name may contain spaces. Keep the workflow API identifier, except that
    // existing Z3 workflows already use Z3.workflow and must continue to work.
    ...(IS_DEFAULT ? [] : ["T3\\.workflow", "T3: \\{ \\.\\.\\.t3, workflow \\}"]),
    // A translator's hint is part of its string's key, and nobody else reads it.
    '\\bcontext(?:=|: )"[^"]*"',
    // T3 Code on other machines, or an agent, compares these exact strings with ours.
    '"T3 Code · "',
    '"T3 Code \\(background compaction\\)"',
    'CODEX_CLIENT_NAME = "T3 Code"',
    // Ends T3's block in a stored prompt, so history from before and after a rename reads alike.
    '\\[T3 Code (?=\\$\\{|")',
    // Folders that older versions made.
    '"T3 Code \\((?:Alpha|Dev)\\)"(?=, "t3code"| \\})',
    "(?:Movies|Pictures)/T3 Code",
    // The author of hidden commits that keep a thread's history.
    'GIT_(?:AUTHOR|COMMITTER)_NAME: "T3 Code"',
  ].join("|"),
  "gu",
);
const COMPANY = new RegExp(`T3 Tools\\b|${KEEP_COPY.join("|")}`, "u");

const HOLE = "\u0000";
export const renameSource = (text) => {
  const kept = text.match(KEEP) ?? [];
  return text
    .replace(KEEP, HOLE)
    .replace(SOURCE_NAMES, (_, device) => (device ? ARTIFACT : NAME))
    .replaceAll("T3%20Code", encodeURIComponent(NAME))
    .split(HOLE)
    .map((part, index) => part + (kept[index] ?? ""))
    .join("");
};
export const renameCopy = (text) => text.replace(COPY_NAMES, NAME);
/** For text about T3 Code itself, and for text that is only ever Z3's. */
export const renameOwn = (text) => text.replace(new RegExp(OWN, "gu"), NAME);

/** Whether an English catalog entry, and so its translations, is about T3 Code or its company. */
export const keepsCopy = (english) =>
  COMPANY.test(
    typeof english === "string" ? english : JSON.stringify(english).replaceAll('\\"', '"'),
  );
