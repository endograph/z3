#!/usr/bin/env node
/**
 * MOCK `claude`: answers the real Claude Agent SDK's stream-json protocol with frames from the
 * recorded transcript beside it, and no model. The README beside the lab lists what a prompt can
 * say. `claude auth login` takes "code-of-<name>" and is then signed in as that name.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

import { account, generated, hold, instructionsIn, parseInstruction, run } from "./account.mjs";
import { callTool } from "./mcp.mjs";

if (process.argv.includes("--version")) {
  console.log("2.1.285 (Claude Code)");
  process.exit(0);
}
const { folder, log, login, logInstructions, logLaunch, logPrompt, signIn, signOut } =
  account("claude");
if (process.argv[2] === "whoami") {
  console.log(`claude=${login()}`);
  process.exit(0);
}
if (process.argv[2] === "auth") {
  const command = process.argv[3];
  logLaunch("claude-auth");
  if (command === "status") console.log(JSON.stringify({ loggedIn: login() !== null }));
  else if (command === "logout") signOut();
  else {
    console.log("Visit https://claude.ai/oauth/authorize?code=true&state=lab");
    const code = await new Promise((resolve) =>
      NodeReadline.createInterface({ input: process.stdin }).once("line", resolve),
    );
    if (!code.startsWith("code-of-")) process.exit(1);
    signIn(code.slice("code-of-".length), process.argv[4]);
  }
  process.exit(0);
}
const option = (name) => {
  const joined = process.argv.find((entry) => entry.startsWith(`${name}=`));
  if (joined !== undefined) return joined.slice(name.length + 1);
  return process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
};
const session_id = option("--session-id") ?? option("--resume") ?? NodeCrypto.randomUUID();
const frames = NodeFS.readFileSync(new URL("claude.ndjson", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line).frame);
const recorded = (type, subtype) => ({
  ...structuredClone(
    frames.find((frame) => frame?.type === type && (!subtype || frame.subtype === subtype)),
  ),
  session_id,
  uuid: NodeCrypto.randomUUID(),
});
if (option("--input-format") !== "stream-json") {
  logLaunch("claude-helper");
  if (login() === null) process.exit(1);
  const schema = option("--json-schema");
  console.log(
    JSON.stringify({ ...recorded("result"), structured_output: generated(schema, login()) }),
  );
  process.exit(0);
}
NodeFS.mkdirSync(`${folder}/sessions`, { recursive: true });
const memoryFile = `${folder}/sessions/${session_id}.json`;
if (option("--resume") !== undefined && !NodeFS.existsSync(memoryFile)) {
  console.error(`No conversation found with session ID: ${session_id}`);
  process.exit(1);
}
let memory = NodeFS.existsSync(memoryFile)
  ? JSON.parse(NodeFS.readFileSync(memoryFile, "utf8"))
  : [];
const remember = (next) => {
  memory = next;
  NodeFS.writeFileSync(memoryFile, JSON.stringify(memory));
};
logLaunch();
logInstructions(session_id, option("--append-system-prompt") ?? "");

const emit = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let turn;
const answers = new Map();
/** Asks the person through the SDK, as Claude does before it uses a tool. */
const askToUse = (tool_name, input) =>
  new Promise((resolve) => {
    const request_id = NodeCrypto.randomUUID();
    answers.set(request_id, resolve);
    const tool_use_id = `toolu_${NodeCrypto.randomUUID()}`;
    const request = { subtype: "can_use_tool", tool_name, tool_use_id, input };
    emit({ type: "control_request", request_id, request });
  });
const ask = async (question) => {
  const answer = await askToUse("AskUserQuestion", {
    questions: [
      {
        question,
        header: "Choice",
        multiSelect: false,
        options: [
          { label: "Blue", description: "The first" },
          { label: "Green", description: "The second" },
        ],
      },
    ],
  });
  return JSON.stringify(answer?.updatedInput?.answers ?? answer?.message ?? null);
};

const servers = {};

async function take(content) {
  const text =
    typeof content === "string" ? content : content.map((part) => part.text ?? "").join("\n");
  logPrompt(session_id, text);
  emit({ ...recorded("system", "init"), cwd: process.cwd(), model: option("--model") });
  const current = (turn = { cancelled: false });
  const end = (result, failed) =>
    emit({
      ...recorded("result"),
      result,
      is_error: failed,
      ...(failed ? { subtype: "error_during_execution", errors: [result] } : {}),
    });
  if (login() === null) return end("Not logged in. Please run /login", true);
  if (text.trim() === "/compact") {
    remember([`summary of ${memory.length} messages`]);
    const compact_metadata = { trigger: "manual", pre_tokens: 100 };
    emit({ ...recorded("system", "init"), subtype: "compact_boundary", compact_metadata });
    return end("", false);
  }
  const said = [];
  for (const line of instructionsIn(text)) {
    if (current.cancelled) break;
    const { verb, rest } = parseInstruction(line);
    if (verb === "SAY") said.push(rest);
    else if (verb === "HOLD") await hold(rest, () => current.cancelled);
    else if (verb === "RUN") said.push((await run(rest)).output.trim());
    else if (verb === "QUESTION") said.push(`Answered: ${await ask(rest)}`);
    else if (verb === "CONTEXT") {
      said.push(`I remember ${memory.length} messages: ${JSON.stringify(memory)}`);
    } else if (verb === "ASK") {
      const { behavior } = await askToUse("Bash", { command: rest, description: rest });
      said.push(`Approval answer: ${behavior === "allow" ? "yes" : "no"}`);
    } else if (verb === "DELEGATE") {
      said.push(await callTool(servers, "delegate_task", { task: rest, mode: "async" }));
    } else if (verb === "TOOL") {
      const [, name, input] = /^(\S+)\s+(.*)$/s.exec(rest);
      said.push(await callTool(servers, name, JSON.parse(input)));
    }
  }
  remember([...memory, text]);
  if (current.cancelled) return end("Interrupted", true);
  const answer = said.join("\n\n") || `${login()} is done.`;
  const message = recorded("assistant");
  message.message.id = `msg_${NodeCrypto.randomUUID()}`;
  message.message.content = [{ type: "text", text: answer }];
  emit(message);
  // What T3 Code reads usage from: a transcript in the account folder.
  message.message.usage = { input_tokens: 1000 + login().length, output_tokens: 10 };
  const transcripts = `${folder}/projects/lab`;
  NodeFS.mkdirSync(transcripts, { recursive: true });
  const line = {
    type: "assistant",
    timestamp: new Date().toISOString(),
    sessionId: session_id,
    requestId: NodeCrypto.randomUUID(),
    message: message.message,
  };
  NodeFS.appendFileSync(`${transcripts}/${session_id}.jsonl`, `${JSON.stringify(line)}\n`);
  end(answer, false);
}

NodeReadline.createInterface({ input: process.stdin })
  .on("line", (line) => {
    const data = JSON.parse(line);
    if (data.type === "user") return take(data.message.content);
    if (data.type === "control_response") {
      const { request_id, response } = data.response;
      answers.get(request_id)?.(response);
      return answers.delete(request_id);
    }
    if (data.type !== "control_request") return;
    const { subtype } = data.request;
    if (subtype === "initialize" && data.request.appendSystemPrompt) {
      logInstructions(session_id, data.request.appendSystemPrompt);
    }
    if (subtype === "initialize" && data.request.mcpServers) {
      Object.assign(servers, data.request.mcpServers);
    }
    if (subtype === "mcp_set_servers") {
      Object.assign(servers, data.request.servers);
      log({ event: "tools", session: session_id, text: JSON.stringify(Object.keys(servers)) });
    }
    if (subtype === "interrupt" && turn !== undefined) turn.cancelled = true;
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: data.request_id,
        response:
          subtype === "mcp_set_servers"
            ? { added: [], removed: [], errors: {} }
            : {
                commands: [],
                models: [],
                agents: [],
                mcp_servers_applied: true,
                account: login()
                  ? { email: `${login()}@claude.invalid`, tokenSource: "claude.ai" }
                  : { tokenSource: "none" },
              },
      },
    });
  })
  .on("close", () => process.exit(0));
