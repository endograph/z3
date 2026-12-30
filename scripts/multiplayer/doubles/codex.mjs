#!/usr/bin/env node
/**
 * MOCK `codex app-server`: answers T3 Code's real Codex adapter with frames from the recorded
 * transcript beside it, and no model. Follows the prompt lines SAY, HOLD, RUN, TOOL and ASK. A device
 * code counts as entered once the file `approved` in its folder says as whom.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

import { account, generated, hold, instructionsIn, parseInstruction, run } from "./account.mjs";
import { callTool } from "./mcp.mjs";

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.145.0");
  process.exit(0);
}
// T3 Code asks once which options there are, before anyone is involved.
if (process.argv.includes("--help")) process.exit(0);
const { folder, log, login, logInstructions, logLaunch, logPrompt, signIn, signOut } =
  account("codex");
if (process.argv[2] === "whoami") {
  console.log(`codex=${login()}`);
  process.exit(0);
}
const frames = NodeFS.readFileSync(new URL("codex.ndjson", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const recorded = (method) =>
  structuredClone(
    frames.find((row) => row.label === method && row.type === "emit_inbound").frame.result,
  );
if (!process.argv.includes("app-server")) {
  logLaunch("codex-helper");
  const file = (name) => process.argv[process.argv.indexOf(name) + 1];
  if (process.argv.includes("mcp")) console.log("[]");
  else if (login() === null) process.exit(1);
  else if (process.argv.includes("--output-schema")) {
    const answer = generated(NodeFS.readFileSync(file("--output-schema"), "utf8"), login());
    NodeFS.writeFileSync(file("--output-last-message"), JSON.stringify(answer));
  }
  process.exit(0);
}
logLaunch();

const emit = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => emit({ method, params, emittedAtMs: Date.now() });
const seconds = () => Math.floor(Date.now() / 1000);
/** Listed whether or not anyone is signed in, as the real one does. */
const MODEL = {
  id: "gpt-6-luna",
  model: "gpt-6-luna",
  displayName: "GPT-6-Luna",
  description: "The lab's own.",
  hidden: false,
  isDefault: true,
  supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced" }],
  defaultReasoningEffort: "medium",
};
const approvals = new Map();
const turns = new Map();
/** What each thread was given, as `mcp_servers.<name>` settings. */
const servers = new Map();
let lastApproval = 900;

async function perform(turn, params) {
  const { threadId, ref } = turn;
  const text = (params.input ?? []).map((part) => part.text ?? "").join("\n");
  logPrompt(threadId, text);
  const said = [];
  for (const line of instructionsIn(text)) {
    if (turn.cancelled) break;
    const { verb, rest } = parseInstruction(line);
    if (verb === "SAY") said.push(rest);
    else if (verb === "HOLD") await hold(rest, () => turn.cancelled);
    else if (verb === "RUN") said.push((await run(rest, params.cwd)).output.trim());
    else if (verb === "TOOL") {
      const [, name, input] = /^(\S+)\s+(.*)$/s.exec(rest);
      said.push(await callTool(servers.get(threadId) ?? {}, name, JSON.parse(input)));
    } else if (verb === "ASK") {
      const id = ++lastApproval;
      const answer = new Promise((resolve) => approvals.set(id, resolve));
      emit({
        id,
        method: "item/commandExecution/requestApproval",
        params: {
          ...ref,
          itemId: NodeCrypto.randomUUID(),
          startedAtMs: Date.now(),
          environmentId: "local",
          kind: "command",
          command: rest,
          reason: rest,
          cwd: process.cwd(),
          commandActions: [{ type: "unknown", command: rest }],
          availableDecisions: ["accept", "cancel"],
        },
      });
      said.push(`Approval answer: ${(await answer)?.decision}`);
    }
  }
  return said.join("\n\n") || `${login()} is done.`;
}

function finish(turn, text, status) {
  const item = {
    type: "agentMessage",
    id: NodeCrypto.randomUUID(),
    text,
    phase: "final_answer",
    memoryCitation: null,
    delivery: null,
    questions: null,
  };
  notify("item/started", { ...turn.ref, item, startedAtMs: Date.now() });
  notify("item/completed", { ...turn.ref, item, completedAtMs: Date.now() });
  notify("turn/completed", {
    threadId: turn.threadId,
    turn: {
      ...turn.recorded,
      status,
      itemsView: "summary",
      items: [item],
      completedAt: seconds(),
      durationMs: 50,
    },
  });
  turns.delete(turn.threadId);
}

function handle(id, method, params) {
  const reply = (result) => emit({ id, result });
  switch (method) {
    case "initialize":
      return reply({ ...recorded(method), codexHome: folder });
    case "config/read":
      return reply(recorded(method));
    case "account/read":
      return reply({
        account: login() && {
          type: "chatgpt",
          email: `${login()}@codex.invalid`,
          planType: "plus",
        },
        requiresOpenaiAuth: true,
      });
    case "account/login/start": {
      if (params.type === "apiKey") {
        signIn("api-key", "apiKey");
        return reply({ type: "apiKey" });
      }
      const loginId = NodeCrypto.randomUUID();
      reply(
        params.type === "chatgpt"
          ? {
              type: "chatgpt",
              loginId,
              authUrl: "https://auth.openai.com/oauth/authorize?state=lab",
            }
          : {
              type: "chatgptDeviceCode",
              loginId,
              verificationUrl: "https://auth.openai.com/codex/device",
              userCode: "CODE-LAB",
            },
      );
      const approved = `${folder}/approved`;
      return void hold(approved, () => false).then(() => {
        signIn(NodeFS.readFileSync(approved, "utf8").trim(), params.type);
        NodeFS.rmSync(approved);
        notify("account/login/completed", { loginId, success: true, error: null });
      });
    }
    case "account/logout":
      signOut();
      return reply({});
    case "skills/list":
      return reply({ data: [] });
    case "model/list":
      return reply({ data: [MODEL] });
    case "thread/start":
    case "thread/resume":
    case "thread/read": {
      const opened = recorded("thread/start");
      const threadId = params.threadId ?? NodeCrypto.randomUUID();
      const rollout = `${folder}/sessions/${threadId}`;
      if (params.threadId !== undefined && !NodeFS.existsSync(rollout)) {
        const message = `no rollout found for thread id ${threadId}`;
        return emit({ id, error: { code: -32600, message } });
      }
      NodeFS.mkdirSync(`${folder}/sessions`, { recursive: true });
      NodeFS.writeFileSync(rollout, "");
      const cwd = params.cwd ?? process.cwd();
      Object.assign(opened, { cwd, runtimeWorkspaceRoots: [cwd], instructionSources: [] });
      Object.assign(opened.thread, {
        id: threadId,
        sessionId: threadId,
        cwd,
        path: rollout,
        environments: [{ environmentId: "local", cwd, runtimeWorkspaceRoots: [cwd] }],
      });
      servers.set(
        threadId,
        Object.fromEntries(
          Object.entries(params.config ?? {}).flatMap(([key, value]) => {
            const [, name] = /^mcp_servers\.([^.]+)$/.exec(key) ?? [];
            return name === undefined ? [] : [[name, { ...value, headers: value.http_headers }]];
          }),
        ),
      );
      logInstructions(threadId, params.developerInstructions ?? "");
      return reply(method === "thread/read" ? { thread: opened.thread } : opened);
    }
    // How T3 Code tells a new session what its thread said before.
    case "thread/inject_items":
      log({ event: "context", session: params.threadId, text: JSON.stringify(params.items) });
      return reply({});
    case "turn/interrupt": {
      const turn = turns.get(params.threadId);
      if (turn !== undefined) turn.cancelled = true;
      return reply({});
    }
    case "turn/start": {
      if (login() === null) {
        return emit({
          id,
          error: { code: -32000, message: "Not signed in. Run codex login." },
        });
      }
      const { threadId } = params;
      const started = {
        ...recorded("turn/start").turn,
        id: NodeCrypto.randomUUID(),
        startedAt: seconds(),
      };
      const turn = {
        threadId,
        recorded: started,
        ref: { threadId, turnId: started.id },
        cancelled: false,
      };
      turns.set(threadId, turn);
      logInstructions(threadId, params.collaborationMode?.settings?.developer_instructions ?? "");
      reply({ turn: started });
      notify("turn/started", { threadId, turn: started });
      return perform(turn, params).then((text) =>
        finish(turn, text, turn.cancelled ? "interrupted" : "completed"),
      );
    }
    default:
      return reply({});
  }
}

NodeReadline.createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params, result } = JSON.parse(line);
    if (method === undefined) {
      approvals.get(id)?.(result);
      approvals.delete(id);
    } else if (id !== undefined) handle(id, method, params ?? {});
  })
  .on("close", () => process.exit(0));
