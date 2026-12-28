/** What every provider double keeps in the home it is given, and the prompt lines they all follow. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const state = NodePath.join(process.env.HOME ?? "/nonexistent", ".agent-double");
/** Whose home this is: the lab writes a name into each one it fills. */
const whose = () => {
  try {
    return NodeFS.readFileSync(
      NodePath.join(process.env.HOME ?? "/nonexistent", ".who"),
      "utf8",
    ).trim();
  } catch {
    return "nobody";
  }
};
export const user = whose();
export const login = () => {
  try {
    return NodeFS.readFileSync(NodePath.join(state, "login"), "utf8").trim();
  } catch {
    return null;
  }
};
/** Signs this person in or out, as the CLI's own command would. */
export const saveLogin = (provider, method) => {
  NodeFS.mkdirSync(state, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(state, "login"), `${user}-login`, { mode: 0o600 });
  log({ event: "sign-in", provider, user, text: method });
};
export const dropLogin = (provider) => {
  NodeFS.rmSync(NodePath.join(state, "login"), { force: true });
  log({ event: "sign-out", provider, user });
};
export const log = (entry) => {
  try {
    NodeFS.mkdirSync(NodePath.join(state, "sessions"), { recursive: true });
    NodeFS.appendFileSync(
      NodePath.join(state, "log.ndjson"),
      `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...entry })}\n`,
    );
  } catch {}
};
export const logLaunch = (provider) =>
  log({
    event: "launch",
    provider,
    user,
    person: process.env.T3_PERSON,
    thread: process.env.T3CODE_THREAD_ID,
    home: process.env.HOME,
    cwd: process.cwd(),
    login: login(),
    secrets: Object.keys(process.env).filter((name) => /TOKEN|_KEY$|SECRET|PASSWORD/i.test(name)),
  });
export const logPrompt = (provider, session, text) =>
  log({ event: "prompt", provider, user, login: login(), session, text });
/** What the provider was told besides the user's message. */
export const logInstructions = (provider, session, text) =>
  log({ event: "instructions", provider, user, session, text });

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
    .replace(/<(followed_thread_updates|environment_instructions)>.*?<\/\1>/gs, "")
    .replace(/^Context handoff \(.*^User message:$/gms, "")
    .split("\n")
    .filter((line) => /^(SAY|HOLD|ASK|RUN|QUESTION|DELEGATE|TOOL|CONTEXT)\b/.test(line));
export const parseInstruction = (line) => {
  const [, verb, rest = ""] = /^(\w+)(?:\s+(.*))?$/s.exec(line) ?? [];
  return { verb, rest };
};
