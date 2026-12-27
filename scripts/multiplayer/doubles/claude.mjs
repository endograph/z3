#!/usr/bin/env node
/**
 * MOCK `claude`: answers the real Claude Agent SDK's stream-json protocol with frames from the
 * recorded transcript beside it, and no model. Follows the prompt lines SAY, HOLD, RUN and CONTEXT.
 * `claude auth login` takes any code that starts with "code".
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

import {
  dropLogin,
  hold,
  instructionsIn,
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
  console.log("2.1.285 (Claude Code)");
  process.exit(0);
}
if (process.argv[2] === "auth") {
  const command = process.argv[3];
  logLaunch("claude-auth");
  if (command === "status") console.log(JSON.stringify({ loggedIn: login() !== null }));
  else if (command === "logout") dropLogin("claude");
  else {
    console.log(`Visit https://claude.ai/oauth/authorize?code=true&state=for-${user}`);
    const code = await new Promise((resolve) =>
      NodeReadline.createInterface({ input: process.stdin }).once("line", resolve),
    );
    if (!code.startsWith("code")) process.exit(1);
    saveLogin("claude", process.argv[4]);
  }
  process.exit(0);
}
const option = (name) =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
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
const memoryFile = `${state}/sessions/${session_id}.json`;
let memory = [];
try {
  memory = JSON.parse(NodeFS.readFileSync(memoryFile, "utf8"));
} catch {}
if (option("--input-format") !== "stream-json") {
  logLaunch("claude-helper");
  process.exit(1);
}
logLaunch("claude");
logInstructions("claude", session_id, option("--append-system-prompt") ?? "");

const emit = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let turn;
const answers = new Map();
/** Asks the person through the SDK, as Claude's own question tool does. */
const ask = (question) =>
  new Promise((resolve) => {
    const request_id = NodeCrypto.randomUUID();
    answers.set(request_id, resolve);
    emit({
      type: "control_request",
      request_id,
      request: {
        subtype: "can_use_tool",
        tool_name: "AskUserQuestion",
        tool_use_id: `toolu_${NodeCrypto.randomUUID()}`,
        input: {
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
        },
      },
    });
  });

async function take(content) {
  const text =
    typeof content === "string" ? content : content.map((part) => part.text ?? "").join("\n");
  logPrompt("claude", session_id, text);
  emit({ ...recorded("system", "init"), cwd: process.cwd(), model: option("--model") });
  const current = (turn = { cancelled: false });
  const end = (result, failed) =>
    emit({
      ...recorded("result"),
      result,
      is_error: failed,
      ...(failed ? { subtype: "error_during_execution", errors: [result] } : {}),
    });
  if (login() === null) return end(`No login for ${user}. Sign in first.`, true);
  const said = [];
  for (const line of instructionsIn(text)) {
    if (current.cancelled) break;
    const { verb, rest } = parseInstruction(line);
    if (verb === "SAY") said.push(rest);
    else if (verb === "HOLD") await hold(rest, () => current.cancelled);
    else if (verb === "RUN") said.push((await run(rest)).output.trim());
    else if (verb === "QUESTION") said.push(`Answered: ${JSON.stringify(await ask(rest))}`);
    else if (verb === "CONTEXT") said.push(`I remember ${memory.length} messages`);
  }
  memory.push(text);
  NodeFS.writeFileSync(memoryFile, JSON.stringify(memory));
  if (current.cancelled) return end("Interrupted", true);
  const answer = said.join("\n\n") || `${login()} is done.`;
  const message = recorded("assistant");
  message.message.id = `msg_${NodeCrypto.randomUUID()}`;
  message.message.content = [{ type: "text", text: answer }];
  emit(message);
  end(answer, false);
}

NodeReadline.createInterface({ input: process.stdin })
  .on("line", (line) => {
    const data = JSON.parse(line);
    if (data.type === "user") return take(data.message.content);
    if (data.type === "control_response") {
      const { request_id, response } = data.response;
      answers.get(request_id)?.(response?.updatedInput?.answers ?? response?.message ?? null);
      return answers.delete(request_id);
    }
    if (data.type !== "control_request") return;
    const { subtype } = data.request;
    if (subtype === "initialize" && data.request.appendSystemPrompt) {
      logInstructions("claude", session_id, data.request.appendSystemPrompt);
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
                  ? { email: `${user}@claude.invalid`, tokenSource: "claude.ai" }
                  : { tokenSource: "none" },
              },
      },
    });
  })
  .on("close", () => process.exit(0));
