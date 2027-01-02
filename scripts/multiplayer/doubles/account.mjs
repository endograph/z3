/**
 * What the coding agent doubles share: the folder each keeps its sign-in and sessions in, the
 * prompt lines they follow, and a log in `agent.ndjson` beside the lab's other logs.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const home = process.env.HOME ?? "/nonexistent";
/** As the real CLIs do: one variable moves the folder, and another replaces its sign-in. */
const PROVIDERS = {
  claude: { folder: process.env.CLAUDE_CONFIG_DIR || `${home}/.claude`, key: "ANTHROPIC_API_KEY" },
  codex: { folder: process.env.CODEX_HOME || `${home}/.codex`, key: "CODEX_API_KEY" },
};

const log = (entry) => {
  try {
    NodeFS.appendFileSync(
      NodePath.join(import.meta.dirname, "../agent.ndjson"),
      `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, person: process.env.T3_PERSON, name: process.env.T3_PERSON_NAME, ...entry })}\n`,
    );
  } catch {}
};

export const account = (provider) => {
  const { folder, key } = PROVIDERS[provider];
  if (!NodeFS.existsSync(folder)) {
    // Codex refuses a missing CODEX_HOME. Claude makes its folder.
    if (process.env.CODEX_HOME && provider === "codex") throw new Error(`No ${folder}`);
    NodeFS.mkdirSync(folder, { recursive: true });
  }
  const file = NodePath.join(folder, "login");
  const login = () => {
    if (process.env[key]) return process.env[key];
    try {
      return NodeFS.readFileSync(file, "utf8").trim();
    } catch {
      return null;
    }
  };
  const write = (entry) => log({ provider, folder, login: login(), ...entry });
  return {
    folder,
    login,
    /** Signs this folder in or out, as the CLI's own command would. */
    signIn: (as, text) => {
      NodeFS.writeFileSync(file, as, { mode: 0o600 });
      write({ event: "sign-in", text });
    },
    signOut: () => {
      NodeFS.rmSync(file, { force: true });
      write({ event: "sign-out" });
    },
    log: write,
    logLaunch: (as = provider) =>
      write({
        event: "launch",
        provider: as,
        args: process.argv.slice(2, 5).join(" "),
        thread: process.env.T3CODE_THREAD_ID,
        home,
        cwd: process.cwd(),
      }),
    logPrompt: (session, text) => write({ event: "prompt", session, text }),
    /** What the provider was told besides the user's message. */
    logInstructions: (session, text) => write({ event: "instructions", session, text }),
  };
};

/** Answers T3 Code's request for a title, commit message or branch name with who is signed in. */
export const generated = (schema, login) =>
  Object.fromEntries(
    Object.entries(JSON.parse(schema).properties ?? {}).map(([name, { type }]) => [
      name,
      type === "array" ? [] : type === "boolean" ? false : `By ${login}`,
    ]),
  );

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Works until the file exists, with a child process of its own, as a real CLI's tools have. */
export async function hold(file, isCancelled) {
  const child = NodeChildProcess.spawn("sleep", ["100000"], { stdio: "ignore" });
  while (!NodeFS.existsSync(file) && !isCancelled()) await sleep(50);
  child.kill();
}

export const run = (command, cwd, onChild = () => {}) =>
  new Promise((resolve) => {
    const child = NodeChildProcess.spawn("/bin/bash", ["-c", command], { cwd });
    onChild(child);
    let text = "";
    child.stdout.on("data", (data) => (text += data));
    child.stderr.on("data", (data) => (text += data));
    child.on("close", (code) => resolve({ output: text, code }));
  });

/** The prompt's own instructions, without what it quotes from the history or from other people. */
export const instructionsIn = (text) =>
  text
    .replace(/<(followed_threads|environment_instructions)\b[^>]*>.*?<\/\1\b[^>]*>/gs, "")
    .replace(/^Context handoff \(.*^User message:$/gms, "")
    .split("\n")
    .filter((line) => /^(SAY|HOLD|ASK|RUN|QUESTION|DELEGATE|TOOL|CONTEXT)\b/.test(line));
export const parseInstruction = (line) => {
  const [, verb, rest = ""] = /^(\w+)(?:\s+(.*))?$/s.exec(line) ?? [];
  return { verb, rest };
};
