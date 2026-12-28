/** How the coding agent doubles call the MCP servers that T3 Code gives their sessions. */
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";

/** Speaks MCP to one of the session's servers: a function that posts a message, and one that ends. */
function connect(server) {
  if (server.url !== undefined) {
    let session;
    return {
      close: () => {},
      post: async (message) => {
        const response = await fetch(server.url, {
          method: "POST",
          headers: {
            ...server.headers,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(session === undefined ? {} : { "mcp-session-id": session }),
          },
          body: JSON.stringify(message),
        });
        session ??= response.headers.get("mcp-session-id") ?? undefined;
        const text = await response.text();
        return text
          .split("\n")
          .map((line) => line.replace(/^data: ?/, ""))
          .filter((line) => line.startsWith("{"))
          .map((line) => JSON.parse(line))
          .find((answer) => answer.id === message.id);
      },
    };
  }
  const child = NodeChildProcess.spawn(server.command, server.args ?? [], {
    env: { ...process.env, ...server.env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map();
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  const ended = new Promise((resolve) => child.on("exit", () => resolve(undefined)));
  return {
    close: () => child.kill(),
    post: (message) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      if (message.id === undefined) return undefined;
      return Promise.race([ended, new Promise((resolve) => waiting.set(message.id, resolve))]);
    },
  };
}
/** Calls T3 Code's own tool, or `server:tool` of another server the session was given. */
export async function callTool(servers, tool, args) {
  const [name, from = "t3-code"] = tool.split(":").reverse();
  if (servers[from] === undefined) return `${name} failed: no MCP server ${from}`;
  const { post, close } = connect(servers[from]);
  const jsonrpc = "2.0";
  try {
    const clientInfo = { name: "agent-double", version: "1" };
    const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo };
    await post({ jsonrpc, id: 1, method: "initialize", params });
    await post({ jsonrpc, method: "notifications/initialized" });
    const answer = await post({
      jsonrpc,
      id: 2,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const { result } = answer ?? {};
    return JSON.stringify(result?.structuredContent ?? result ?? answer ?? `${name} failed`);
  } catch (error) {
    return `${name} failed: ${error.message}`;
  } finally {
    close();
  }
}
