// oxlint-disable effecttsgo/global-console -- A lab script reports to the terminal.
/**
 * A shared environment to look at, with the acceptance run's doubles:
 *   node scripts/multiplayer/demo.ts [--dir /tmp/z3-demo] [--port 4310]
 * Prints a sign-in link per browser and serves until Ctrl+C. The web app has to be built first.
 */
import * as NodeUtil from "node:util";

import { Lab, until } from "./lab.ts";

const { values: options } = NodeUtil.parseArgs({
  options: {
    dir: { type: "string", default: "/tmp/z3-demo" },
    port: { type: "string", default: "4310" },
  },
});
const lab = new Lab(options.dir, Number(options.port));
await lab.prepare();

const alice = await lab.share();
const project = await alice.setUp(lab.project);
const thread = await alice.newThread(project, "Plan the demo");
await alice.send(thread, "SAY The demo starts at nine.");
await alice.settled(thread);

const page = (token: string | undefined) => `${lab.origin}/pair#token=${token}`;
const owner = await alice.run({ type: "device.link" });
const bob = await alice.run({ type: "member.add", name: "Bob" });
console.log(`
Open each link in a browser profile of its own; each works once.
  Alice: ${page(owner.token)}
  Bob:   ${page(bob.token)}&shared=1

The agent is a double that follows its prompt, one instruction a line:
  SAY <text>    HOLD ${lab.dir}/release (works until that file exists)
  RUN pwd       ASK <question>    CONTEXT (what it was told so far)

Files: ${lab.dir}    Server log: ${lab.dir}/server.log
Ctrl+C stops the server.`);

let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));
await until("Ctrl+C", () => stopping, 24 * 60 * 60);
await alice.disconnect();
await lab.stop();
