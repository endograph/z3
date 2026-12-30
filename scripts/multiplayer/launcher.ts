// oxlint-disable effecttsgo/node-builtin-import -- A lab script reports to the terminal.
/**
 * The optional launcher in T3 Code's data folder, in a personal environment and a commons:
 *   node scripts/multiplayer/launcher.ts [--dir /tmp/z3-launcher] [--port 4420]
 * MOCKED: the two CLIs. REAL: the server, the launcher from the agents' guide, terminals, MCP
 * servers and processes.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import { HOST_GUIDE } from "../../apps/server/src/mcp/toolkits/sharing/guide.ts";
import { add, check, finish, section, stopped } from "./checks.ts";
import { type Device, Lab, people, providers, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-launcher" },
    port: { type: "string", default: "4420" },
  },
});
const lab = new Lab(options.dir, Number(options.port));
const PROVIDERS = ["codex", "claude"] as const satisfies ReadonlyArray<keyof typeof providers>;
const launcher = NodePath.join(lab.home, "launcher");
const seen = NodePath.join(lab.dir, "launched.log");
const install = (script: string, mode = 0o755) => {
  NodeFS.rmSync(launcher, { recursive: true, force: true });
  NodeFS.writeFileSync(launcher, script);
  NodeFS.chmodSync(launcher, mode);
};
/** The example, exactly as an agent reads it. */
const EXAMPLE = /^ {5}#!\/bin\/sh\n[\s\S]*?exec "\$@"$/m
  .exec(HOST_GUIDE)![0]
  .replace(/^ {5}/gm, "")
  .concat("\n");
const launched = () =>
  NodeFS.existsSync(seen) ? NodeFS.readFileSync(seen, "utf8").trim().split("\n") : [];
const WHERE = 'RUN echo "home=$HOME for=$T3_PERSON_NAME"';
/** Everything a thread shows about its last turn, wherever the reason is kept. */
const failureOf = async (device: Device, threadId: ThreadId) => {
  const projection = await device.projection(threadId);
  const run = projection.runs.at(-1);
  return { status: run?.status, text: JSON.stringify(projection) };
};

try {
  await lab.prepare();
  await lab.start();
  let a = await lab.owner("A");
  let project = await a.setUp(lab.project);

  section("Personal environment");
  const plain = await a.newThread(project, "Without a launcher");
  const without = await a.answer(plain, WHERE);
  check(
    "without a launcher nothing changes",
    without.trim() === `home=${lab.accountHome} for=`,
    without,
  );
  install(
    `#!/bin/sh\necho "$T3CODE_THREAD_ID|\${T3_PERSON-none}|$PWD|$1" >> '${seen}'\nexport LAUNCHED=yes\nexec "$@"\n`,
  );
  const through = await a.newThread(project, "Through a launcher");
  check(
    "one put there is used from the next start, by agents",
    (await a.answer(through, "RUN echo launched=$LAUNCHED")).includes("launched=yes") &&
      launched().some((line) => line.startsWith(`${through}|none|${lab.project}|/`)),
    launched(),
  );
  const shell = await a.shell(through, lab.project, "echo launched=$LAUNCHED");
  check("and terminals", shell.text.includes("launched=yes"), shell.text);
  await a.disconnect();
  await lab.stop();

  section("A home for each person");
  await lab.prepare();
  install(EXAMPLE);
  a = await lab.share();
  project = await a.setUp(lab.project);
  const b = await add(lab, a, "bob");
  const homeOf = (user: "alice" | "bob") =>
    NodePath.join(lab.accountHome, "homes", lab.memberOf(user));
  const shells = await Promise.all(
    [a, b].map(async (device, index) => {
      const { user } = people[index]!;
      const thread = await device.newThread(project, `Shell of ${user}`);
      const { text } = await device.shell(thread, lab.project, `echo home=$HOME; claude whoami`);
      return text.includes(`home=${homeOf(user)}`) && text.includes(`claude=${user}`);
    }),
  );
  check(
    "each terminal has its person's home, and their sign-ins as before",
    shells.every(Boolean),
    shells,
  );
  for (const provider of PROVIDERS) {
    const [forA, forB] = await Promise.all(
      [a, b].map(async (device) => {
        const thread = await device.newThread(project, provider, "full-access", provider);
        return device.answer(thread, `${WHERE}\nRUN ${provider} whoami`);
      }),
    );
    check(
      `${provider}: both agents at once, each in their person's home with their sign-in`,
      forA!.includes(`home=${homeOf("alice")} for=Alice`) &&
        forA!.includes(`${provider}=alice`) &&
        forB!.includes(`home=${homeOf("bob")} for=Bob`) &&
        forB!.includes(`${provider}=bob`),
      { forA, forB },
    );
  }
  const owners = await a.newThread(project, "Settings");
  const saved = await a.answer(
    owners,
    `TOOL t3_mcp_server_update ${JSON.stringify({
      name: "lab-env",
      server: {
        command: "/bin/sh",
        args: ["-c", `echo "$HOME" > '${lab.dir}/mcp-'"$T3_PERSON_NAME"; exec cat`],
      },
    })}`,
  );
  const withTool = await b.newThread(project, "With a tool", "full-access", "codex");
  const used = await b.answer(withTool, "TOOL lab-env:any {}");
  const mcpHome = NodePath.join(lab.dir, "mcp-Bob");
  check(
    "an MCP server that T3 Code starts for an agent has its person's home",
    await until(
      "the MCP server",
      () =>
        NodeFS.existsSync(mcpHome) && NodeFS.readFileSync(mcpHome, "utf8").trim() === homeOf("bob"),
      20,
    ).catch(() => false),
    { saved, used },
  );
  const checked = await b.call((client) => client["server.refreshProviders"]({}));
  check(
    "T3 Code's own checks read the same sign-in",
    checked.providers.find((entry) => entry.instanceId === providers.codex.instanceId)?.auth
      .email === "bob@codex.invalid",
  );

  section("One that cannot run");
  const attempts: ReadonlyArray<readonly [string, () => void]> = [
    ["without permission to run", () => install(EXAMPLE, 0o644)],
    [
      "that is a folder",
      () => {
        NodeFS.rmSync(launcher);
        NodeFS.mkdirSync(launcher);
      },
    ],
    [
      "that points nowhere",
      () => {
        NodeFS.rmSync(launcher, { recursive: true });
        NodeFS.symlinkSync("/nonexistent/launcher", launcher);
      },
    ],
    ["whose interpreter is missing", () => install('#!/nonexistent/sh\nexec "$@"\n')],
  ];
  for (const [what, breakIt] of attempts) {
    breakIt();
    const before = lab.agentLog("bob").filter((entry) => entry.event === "prompt").length;
    const outcomes = await Promise.all(
      PROVIDERS.map(async (provider) => {
        const thread = await b.newThread(project, `Broken ${provider}`, "full-access", provider);
        await b.send(thread, "SAY should not run");
        await b.settled(thread);
        return { provider, ...(await failureOf(b, thread)) };
      }),
    );
    check(
      `${what}: no agent starts, and each thread names the launcher`,
      outcomes.every(({ status, text }) => status === "failed" && text.includes(launcher)) &&
        lab.agentLog("bob").filter((entry) => entry.event === "prompt").length === before,
      outcomes.map(({ provider, status, text }) => ({
        provider,
        status,
        named: text.includes(launcher),
        message: /"(?:message|detail|text)":"[^"]*(?:launch|exit|start)[^"]*"/i.exec(text)?.[0],
      })),
    );
    const thread = await b.newThread(project, `Broken shell`);
    const terminal = { threadId: thread, terminalId: "broken" };
    const events = b.watch((client) =>
      client["terminal.attach"]({ ...terminal, cwd: lab.project, cols: 200, rows: 40 }),
    );
    const said = () => JSON.stringify(events);
    check(
      `${what}: a terminal says so and ends`,
      await until(
        "the terminal",
        () => said().includes(launcher) && /exited|error/.test(said()),
        20,
      ).catch(() => false),
      said(),
    );
  }
  NodeFS.rmSync(launcher);
  const healed = await b.newThread(project, "Without it again");
  const after = await b.answer(healed, WHERE);
  check(
    "once it is removed, work starts without it",
    after.includes(`home=${lab.accountHome} for=Bob`),
    after,
  );
  await Promise.all([a.disconnect(), b.disconnect()]);
} catch (error) {
  stopped(error);
} finally {
  await lab.stop();
}
finish(lab);
