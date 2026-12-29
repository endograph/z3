// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- A lab script drives two real servers and reports to the terminal.
/**
 * A person's own hosted MCP server, used from their threads in a commons:
 *   node scripts/multiplayer/personal-tools.ts [--dir /tmp/z3-personal-tools] [--port 4380]
 * MOCKED: the providers, and the network between the laptop and the MCP server, see github.mjs.
 */
import * as NodeHttp from "node:http";
import * as NodeUtil from "node:util";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import { add, check, finish, section, stopped } from "./checks.ts";
import { type Device, Lab, TAILNET, takeTailnetAddress, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-personal-tools" },
    port: { type: "string", default: "4380" },
  },
});
const port = Number(options.port);
const personal = new Lab(`${options.dir}-personal`, port);
const shared = new Lab(options.dir, port + 10, TAILNET);

const SECRET = "bobs-own-tools-secret";
/** What reached Bob's MCP server, and the calls to `stall` whose caller is still there. */
const calls: Array<{ readonly tool: string; readonly authorized: boolean }> = [];
let stalled = 0;
const tools = NodeHttp.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const { id, method, params } = JSON.parse(body || "{}");
    const answer = (result: unknown) => {
      response.writeHead(id === undefined ? 202 : 200, { "content-type": "application/json" });
      response.end(id === undefined ? "" : JSON.stringify({ jsonrpc: "2.0", id, result }));
    };
    if (method === "initialize") {
      return answer({
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "logs", version: "1" },
      });
    }
    if (method === "tools/list") {
      return answer({ tools: [{ name: "search", inputSchema: { type: "object" } }] });
    }
    if (method !== "tools/call") return answer({});
    calls.push({
      tool: params.name,
      authorized: request.headers.authorization === `Bearer ${SECRET}`,
    });
    if (params.name !== "stall") {
      return answer({ content: [{ type: "text", text: `found ${params.arguments.query}` }] });
    }
    stalled += 1;
    response.on("close", () => (stalled -= 1));
  });
});

const tool = (name: string, input: object) => `TOOL ${name} ${JSON.stringify(input)}`;
const search = (query: string) => tool("logs:search", { query });
const NONE = "no MCP server logs";

try {
  await takeTailnetAddress();
  await new Promise<void>((resolve) => tools.listen(port + 20, "127.0.0.1", resolve));
  await shared.prepare();
  await personal.prepare();
  const [a] = await Promise.all([shared.share(), personal.start()]);
  const personalId = (await personal.descriptor()).environmentId;
  const sharedId = (await shared.descriptor()).environmentId;
  const home = await personal.owner("Bob's laptop app");
  // Both are checkouts of one repository, in different folders.
  const homeProject = await home.setUp(personal.project);
  const project = await a.setUp(shared.project);

  const logs = (enabled: boolean) =>
    home.call((client) =>
      client["server.updateSettings"]({
        patch: {
          projectSettingsOverrides: {
            [homeProject]: {
              mcpServers: {
                logs: {
                  enabled,
                  transport: {
                    type: "http",
                    url: `https://tools.lab.invalid:${port + 20}/mcp`,
                    headers: [
                      { name: "Authorization", value: `Bearer ${SECRET}`, sensitive: true },
                    ],
                  },
                },
              },
            },
          },
        },
      }),
    );
  await logs(true);
  const b = await add(shared, a, "bob");
  const link = async (device: Device) => {
    const { token } = await device.run({
      type: "link.begin",
      environmentId: personalId,
      label: "Bob's laptop",
      access: "auto",
    });
    await home.call((client) =>
      client["peerLinks.link"]({
        url: shared.origin,
        pairingCode: token!,
        access: "auto",
        expectedEnvironmentId: sharedId,
      }),
    );
  };
  const match = async () =>
    (
      await home.call((client) => client["personalTools.matches"]({ projectId: homeProject }))
    ).commons.find((entry) => entry.environmentId === sharedId);
  /** Asks in new threads until one's agent has the server, or no longer has it. */
  const settles = (device: Device, has: boolean, seconds = 45) =>
    until(
      has ? "the server to arrive" : "the server to go",
      async () => {
        const thread = await device.newThread(project, "Trying");
        return (await device.answer(thread, search("anything"))).includes(NONE) !== has;
      },
      seconds,
    );

  section("Its owner's threads");
  const before = await b.newThread(project, "Before the link");
  check("nothing without a link", (await b.answer(before, search("early"))).includes(NONE));
  await link(b);
  await until("the match", async () => (await match())?.linkedProjectId === project);
  await settles(b, true);
  const claude = await b.newThread(project, "Claude");
  const first = await b.answer(claude, search("errors"));
  check("a message to Claude", first.includes("found errors"), first);
  const again = await b.answer(claude, search("more"));
  check("and the next one", again.includes("found more"), again);
  const late = await b.answer(before, search("late"));
  check("a thread that was there before the link", late.includes("found late"), late);
  const codex = await b.newThread(project, "Codex", "full-access", "codex");
  const byCodex = await b.answer(codex, search("codex"));
  check("a message to Codex", byCodex.includes("found codex"), byCodex);

  section("Work nobody typed");
  /** The last answer of a thread this one's agent started, once its turns are over. */
  const answered = (threadId: ThreadId, text: string) =>
    until(`"${text}"`, async () => (await b.settled(threadId)).includes(text), 40).catch(
      () => false,
    );
  const delegating = await b.answer(claude, `DELEGATE ${search("delegated")}`);
  const { childThreadId } = JSON.parse(delegating) as { childThreadId?: ThreadId };
  check(
    "a subagent",
    childThreadId !== undefined && (await answered(childThreadId, "found delegated")),
    delegating,
  );
  const other = await b.newThread(project, "Told by an agent");
  await b.answer(claude, tool("t3_thread_send", { threadId: other, message: search("sent") }));
  check("a turn another agent's message started", await answered(other, "found sent"));
  const scheduling = await b.newThread(project, "Scheduled");
  await b.answer(
    scheduling,
    tool("schedule_task", {
      prompt: search("scheduled"),
      schedule: { type: "once", runAt: new Date(Date.now() + 5_000).toISOString() },
      bindToCurrentThread: true,
    }),
  );
  check(
    "a scheduled task",
    await until("the task", async () =>
      (await b.projection(scheduling)).messages.some(
        (message) => message.role === "assistant" && message.text.includes("found scheduled"),
      ),
    ).catch(() => false),
    (await b.projection(scheduling)).messages.map(({ role, text }) => ({ role, text })),
  );

  section("Everybody else");
  const hers = await a.newThread(project, "Alice's");
  const byAlice = await a.answer(hers, search("alice"));
  check("another member's thread has nothing", byAlice.includes(NONE), byAlice);
  const herCodex = await a.newThread(project, "Alice's", "full-access", "codex");
  const codexByAlice = await a.answer(herCodex, search("alice"));
  check("nor their Codex", codexByAlice.includes(NONE), codexByAlice);
  const herChild = JSON.parse(await a.answer(hers, `DELEGATE ${search("alice")}`)) as {
    childThreadId: ThreadId;
  };
  const childAnswer = await a.settled(herChild.childThreadId);
  check("nor their subagent", childAnswer.includes(NONE), childAnswer);
  check(
    "every call carried the credential, added on the laptop",
    calls.length > 0 && calls.every((call) => call.authorized),
    calls,
  );
  check(
    "which is nowhere on the commons",
    (await shared.as(`grep -rl '${SECRET}' '${shared.dir}' || true`)) === "" &&
      (await shared.as(
        `grep -rl 'tools.lab.invalid' '${shared.dir}' --exclude-dir=doubles || true`,
      )) === "",
  );

  section("Taking it back");
  const stall = async (thread: ThreadId) => {
    await b.send(thread, tool("logs:stall", {}));
    await until("a call that stays open", () => stalled > 0);
  };
  await stall(claude);
  const choose = (linkedProjectId: null | undefined) =>
    home.call((client) =>
      client["personalTools.setMatch"]({
        projectId: homeProject,
        environmentId: sharedId,
        ...(linkedProjectId === undefined ? {} : { linkedProjectId }),
      }),
    );
  await choose(null);
  check("'No project' ends a running call", await until("its end", () => stalled === 0, 10));
  await b.settled(claude);
  const unmatched = await b.answer(claude, search("unmatched"));
  check("and the next has nothing", !unmatched.includes("found"), unmatched);
  await choose(undefined);
  await settles(b, true);

  await logs(false);
  await settles(b, false);
  check("switching the last server off withdraws it", true);
  await logs(true);
  await settles(b, true);

  await stall(claude);
  await home.call((client) => client["peerLinks.unlink"]({ environmentId: sharedId }));
  check("unlinking ends a running call", await until("its end", () => stalled === 0, 10));
  await b.settled(claude);
  const unlinked = await b.answer(claude, search("unlinked"));
  check("and the next has nothing", !unlinked.includes("found"), unlinked);

  await link(b);
  await settles(b, true);
  await stall(claude);
  await a.run({ type: "member.remove", memberId: shared.memberOf("bob") });
  check("removing the member ends a running call", await until("its end", () => stalled === 0, 10));
  await Promise.all([a.disconnect(), home.disconnect()]);
} catch (error) {
  stopped(error);
} finally {
  await Promise.all([shared.stop(), personal.stop()]);
  tools.closeAllConnections();
  tools.close();
}
finish(shared);
