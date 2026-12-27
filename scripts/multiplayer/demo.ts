// oxlint-disable effecttsgo/global-console -- A lab script reports to the terminal.
/**
 * A shared environment to look at, with the acceptance run's disposable accounts and doubles:
 *   node scripts/multiplayer/demo.ts [--dir /workspace/z3-demo] [--port 4310]
 * Prints a sign-in link per browser and serves until Ctrl+C. The web app has to be built first.
 */
import * as NodeUtil from "node:util";

import { accounts, Lab, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/workspace/z3-demo" },
    port: { type: "string", default: "4310" },
  },
});
const lab = new Lab(options.dir, Number(options.port));
await lab.prepare();
await lab.start();

const alice = await lab.owner("Lab script");
const project = await alice.setUp(lab.project);
await alice.run({
  type: "share",
  name: "Alice",
  osUser: accounts.owner,
  servicesUser: accounts.services,
});
const thread = await alice.newThread(project, "Plan the demo");
await alice.send(thread, "SAY The demo starts at nine.");
await alice.settled(thread);

const page = (path: string, token: string | undefined) => `${lab.origin}${path}#token=${token}`;
const owner = await alice.run({ type: "device.link" });
const invite = await alice.run({
  type: "invite",
  name: "Bob",
  osUser: accounts.member,
  requiresApproval: true,
  ttlMinutes: 60,
});
console.log(`
Open each link in a browser profile of its own; each works once.
  Alice: ${page("/pair", owner.token)}
  Bob:   ${page("/join", invite.token)}
         Alice approves Bob under Settings > Sharing & access > People.

The agent is a double that follows its prompt, one instruction a line:
  SAY <text>    HOLD ${lab.dir}/release (works until that file exists)
  RUN id -un    ASK <question>    CONTEXT (what it was told so far)

Files: ${lab.dir}    Server log: ${lab.dir}/server.log
Ctrl+C stops the server.`);

let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));
await until("Ctrl+C", () => stopping, 24 * 60 * 60);
await alice.disconnect();
await lab.stop();
