#!/usr/bin/env node
/**
 * MOCK provider: a deterministic ACP agent with no model and no network. It keeps its login and
 * its sessions in $HOME like a real CLI, and writes who launched it and what it was told to
 * $HOME/.agent-double/log.ndjson. Lines of the prompt are its instructions:
 *   SAY <text>         answers with the text
 *   HOLD <file>        works until the file exists
 *   ASK <question>     asks for approval
 *   RUN <command>      runs a shell command and answers with its output
 *   DELEGATE <prompt>  starts a delegated task through T3 Code's own MCP server
 *   TOOL <name> <json> calls one of T3 Code's own MCP tools
 *   CONTEXT            answers with what this session remembers
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import {
  hold,
  instructionsIn,
  log,
  login,
  logLaunch,
  logPrompt,
  parseInstruction,
  run,
  state,
  user,
} from "./account.mjs";

logLaunch("agent");

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const sessions = new Map();
const pending = new Map();
let nextId = 1;
const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(String(id), resolve);
    send({ id, method, params });
  });
const fail = (code, message) => Object.assign(new Error(message), { code });

const file = (id) => NodePath.join(state, "sessions", `${id}.json`);
const open = (id, params, memory) => {
  const session = { id, cwd: params.cwd, mcp: params.mcpServers ?? [], memory, cancelled: false };
  sessions.set(id, session);
  const servers = session.mcp.map((server) => server.name);
  log({ event: "tools", provider: "agent", user, session: id, text: JSON.stringify(servers) });
  return session;
};
const advertise = (sessionId) =>
  setTimeout(() =>
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "compact", description: "Compact the session" }],
        },
      },
    }),
  );
const remember = (session, text) => {
  session.memory.push(text);
  NodeFS.writeFileSync(file(session.id), JSON.stringify(session.memory));
};
const models = {
  currentModelId: "double",
  availableModels: [{ modelId: "double", name: "Agent double" }],
};

/** Calls a T3 Code tool through the stdio server every ACP agent is given. */
async function callTool(session, name, args) {
  const server = session.mcp.find((entry) => entry.command !== undefined);
  if (server === undefined) throw new Error("T3 Code gave this session no MCP server");
  const child = NodeChildProcess.spawn(server.command, server.args, {
    cwd: session.cwd,
    env: {
      ...process.env,
      ...Object.fromEntries(server.env.map((entry) => [entry.name, entry.value])),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (chunk) => (errors += chunk));
  const waiting = new Map();
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  const ended = new Promise((_, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`MCP server exited with ${code}: ${errors}`)));
  });
  ended.catch(() => {});
  const post = (body) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
  const ask = (body) =>
    Promise.race([ended, new Promise((resolve) => (waiting.set(body.id, resolve), post(body)))]);
  try {
    await ask({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "agent-double", version: "1" },
      },
    });
    post({ method: "notifications/initialized" });
    const answer = await ask({
      id: 2,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return JSON.stringify(answer.result?.structuredContent ?? answer.result ?? answer);
  } finally {
    child.kill();
  }
}

async function perform(session, line, say) {
  const { verb, rest } = parseInstruction(line);
  switch (verb) {
    case "SAY":
      return say(rest);
    case "HOLD":
      say(`Holding for ${NodePath.basename(rest)}.`);
      return hold(rest, () => session.cancelled);
    case "CONTEXT":
      return say(`I remember ${session.memory.length} messages: ${JSON.stringify(session.memory)}`);
    case "RUN": {
      const toolCallId = NodeCrypto.randomUUID();
      const update = (fields) =>
        send({
          method: "session/update",
          params: { sessionId: session.id, update: { toolCallId, ...fields } },
        });
      update({
        sessionUpdate: "tool_call",
        title: rest,
        kind: "execute",
        status: "in_progress",
        rawInput: { command: rest },
      });
      const { output, code } = await run(rest, session.cwd, (child) => (session.child = child));
      update({
        sessionUpdate: "tool_call_update",
        status: code === 0 ? "completed" : "failed",
        content: [{ type: "content", content: { type: "text", text: output } }],
      });
      return say(output.trim() || `exit ${code}`);
    }
    case "ASK": {
      const answer = await request("session/request_permission", {
        sessionId: session.id,
        toolCall: {
          toolCallId: NodeCrypto.randomUUID(),
          title: rest,
          kind: "execute",
          status: "pending",
        },
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      });
      return say(`Approval answer: ${answer?.outcome?.optionId ?? "cancelled"}`);
    }
    case "TOOL": {
      const [, name, input] = /^(\S+)\s+(.*)$/s.exec(rest);
      return say(
        await callTool(session, name, JSON.parse(input)).catch(
          (error) => `${name} failed: ${error.message}`,
        ),
      );
    }
    case "DELEGATE":
      return say(
        await callTool(session, "delegate_task", { task: rest, mode: "async" }).catch(
          (error) => `Delegation failed: ${error.message}`,
        ),
      );
  }
}

async function prompt(session, params) {
  const text = params.prompt.map((part) => part.text ?? "").join("\n");
  logPrompt("agent", session.id, text);
  if (login() === null) throw fail(-32000, `No login in ${state}. Sign in first.`);
  session.cancelled = false;
  if (text.trim() === "/compact") {
    session.memory = [`summary of ${session.memory.length} messages`];
    NodeFS.writeFileSync(file(session.id), JSON.stringify(session.memory));
    return "end_turn";
  }
  const lines = instructionsIn(text);
  const messageId = NodeCrypto.randomUUID();
  let first = true;
  const say = (words) => {
    send({
      method: "session/update",
      params: {
        sessionId: session.id,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId,
          content: { type: "text", text: first ? words : `\n\n${words}` },
        },
      },
    });
    first = false;
  };
  for (const line of lines) {
    if (session.cancelled) break;
    await perform(session, line, say);
  }
  if (lines.length === 0) say(`${login()} is done.`);
  // Without T3 Code's own instructions, which would hide what matters in the log.
  remember(session, text.replace(/<t3_code_instructions>.*?<\/t3_code_instructions>\s*/gs, ""));
  return session.cancelled ? "cancelled" : "end_turn";
}

async function handle(method, params) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
          promptCapabilities: { image: false, embeddedContext: true },
        },
        authMethods: [],
        agentInfo: { name: "agent-double", version: "1" },
      };
    case "session/new": {
      const id = NodeCrypto.randomUUID();
      open(id, params, []);
      advertise(id);
      return { sessionId: id, models };
    }
    case "session/load":
    case "session/resume": {
      if (!NodeFS.existsSync(file(params.sessionId))) {
        throw fail(-32002, `No session ${params.sessionId} in ${state}`);
      }
      open(
        params.sessionId,
        params,
        JSON.parse(NodeFS.readFileSync(file(params.sessionId), "utf8")),
      );
      advertise(params.sessionId);
      return { models };
    }
    case "session/prompt": {
      const session = sessions.get(params.sessionId);
      if (session === undefined) throw fail(-32002, "Unknown session");
      return { stopReason: await prompt(session, params) };
    }
    case "session/close":
      sessions.delete(params.sessionId);
      return {};
    case "authenticate":
    case "session/set_mode":
    case "session/set_model":
      return {};
    default:
      throw fail(-32601, `Method not found: ${method}`);
  }
}

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.method === undefined) {
    pending.get(String(message.id))?.(message.result);
    pending.delete(String(message.id));
  } else if (message.id === undefined) {
    const session = sessions.get(message.params?.sessionId);
    if (message.method === "session/cancel" && session !== undefined) {
      session.cancelled = true;
      session.child?.kill("SIGKILL");
    }
  } else {
    handle(message.method, message.params ?? {}).then(
      (result) => send({ id: message.id, result }),
      (error) =>
        send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } }),
    );
  }
});
