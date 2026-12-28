#!/usr/bin/env node
/** MOCK ssh for Git: serves the disposable bare repository beside it and logs who connected. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const lab = NodePath.dirname(import.meta.dirname);
const service = /git-(?:upload|receive)-pack/.exec(process.argv.at(-1) ?? "")?.[0];
if (service === undefined) {
  console.error("ssh double: only Git is served");
  process.exit(255);
}
NodeFS.appendFileSync(
  NodePath.join(lab, "ssh.ndjson"),
  `${JSON.stringify({ service, home: process.env.HOME })}\n`,
);
const served = NodeChildProcess.spawnSync(service, [NodePath.join(lab, "origin.git")], {
  stdio: "inherit",
});
process.exit(served.status ?? 1);
