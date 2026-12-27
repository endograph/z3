#!/usr/bin/env node
/**
 * MOCK `codex app-server`: answers T3 Code's real Codex adapter with frames from the recorded
 * transcript beside it, and no model. Follows the prompt lines SAY, HOLD, RUN and ASK. A device
 * code counts as entered once ~/.agent-double/approved exists.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

import {
  dropLogin,
  hold,
  instructionsIn,
  log,
  login,
  logInstructions,
  logLaunch,
  logPrompt,
  parseInstruction,
  run,
  saveLogin,
  state,
  user,
} from "./account.mjs";

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.145.0");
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
  // `codex exec`, which writes titles and commit messages: they fall back to plain text.
  logLaunch("codex-helper");
  process.exit(1);
}
logLaunch("codex");

const emit = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => emit({ method, params, emittedAtMs: Date.now() });
const seconds = () => Math.floor(Date.now() / 1000);
const approvals = new Map();
const turns = new Map();
let lastApproval = 900;

async function perform(turn, params) {
  const { threadId, ref } = turn;
  const text = (params.input ?? []).map((part) => part.text ?? "").join("\n");
  logPrompt("codex", threadId, text);
  const said = [];
  for (const line of instructionsIn(text)) {
    if (turn.cancelled) break;
    const { verb, rest } = parseInstruction(line);
    if (verb === "SAY") said.push(rest);
    else if (verb === "HOLD") await hold(rest, () => turn.cancelled);
    else if (verb === "RUN") said.push((await run(rest, params.cwd)).output.trim());
    else if (verb === "ASK") {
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
      return reply({ ...recorded(method), codexHome: `${process.env.HOME}/.codex` });
    case "config/read":
      return reply(recorded(method));
    case "account/read":
      return reply({
        account: login() && {
          type: "chatgpt",
          email: `${user}@codex.invalid`,
          planType: "plus",
        },
        requiresOpenaiAuth: true,
      });
    case "account/login/start": {
      if (params.type === "apiKey") {
        saveLogin("codex", "apiKey");
        return reply({ type: "apiKey" });
      }
      const loginId = NodeCrypto.randomUUID();
      reply(
        params.type === "chatgpt"
          ? {
              type: "chatgpt",
              loginId,
              authUrl: `https://auth.openai.com/oauth/authorize?state=${user}`,
            }
          : {
              type: "chatgptDeviceCode",
              loginId,
              verificationUrl: "https://auth.openai.com/codex/device",
              userCode: `CODE-${user.toUpperCase()}`,
            },
      );
      const approved = `${state}/approved`;
      return void hold(approved, () => false).then(() => {
        NodeFS.rmSync(approved, { force: true });
        saveLogin("codex", params.type);
        notify("account/login/completed", { loginId, success: true, error: null });
      });
    }
    case "account/logout":
      dropLogin("codex");
      return reply({});
    case "skills/list":
    case "model/list":
      return reply({ data: [] });
    case "thread/start":
    case "thread/resume":
    case "thread/read": {
      const opened = recorded("thread/start");
      const threadId = params.threadId ?? NodeCrypto.randomUUID();
      const cwd = params.cwd ?? process.cwd();
      Object.assign(opened, { cwd, runtimeWorkspaceRoots: [cwd], instructionSources: [] });
      Object.assign(opened.thread, {
        id: threadId,
        sessionId: threadId,
        cwd,
        path: `${state}/${threadId}`,
        environments: [{ environmentId: "local", cwd, runtimeWorkspaceRoots: [cwd] }],
      });
      logInstructions("codex", threadId, params.developerInstructions ?? "");
      return reply(method === "thread/read" ? { thread: opened.thread } : opened);
    }
    case "turn/interrupt": {
      const turn = turns.get(params.threadId);
      if (turn !== undefined) turn.cancelled = true;
      return reply({});
    }
    case "turn/start": {
      if (login() === null) {
        return emit({
          id,
          error: { code: -32000, message: `No login for ${user}. Sign in first.` },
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
      logInstructions(
        "codex",
        threadId,
        params.collaborationMode?.settings?.developer_instructions ?? "",
      );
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
  .on("close", () => {
    log({ event: "exit", provider: "codex", user });
    process.exit(0);
  });
