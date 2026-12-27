#!/usr/bin/env node
/** MOCK ssh for Git: serves the disposable bare repository beside it and logs who connected. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const lab = NodePath.dirname(import.meta.dirname);
const service = /git-(?:upload|receive)-pack/.exec(process.argv.at(-1) ?? "")?.[0];
if (service === undefined) {
  console.error("ssh double: only Git is served");
  process.exit(255);
}
NodeFS.appendFileSync(
  NodePath.join(lab, "ssh.ndjson"),
  `${JSON.stringify({ service, user: NodeOS.userInfo().username, home: process.env.HOME })}\n`,
);
const served = NodeChildProcess.spawnSync(
  "/bin/sh",
  ["-c", 'umask 0002; exec "$0" "$1"', service, NodePath.join(lab, "origin.git")],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "safe.directory",
      GIT_CONFIG_VALUE_0: "*",
    },
  },
);
process.exit(served.status ?? 1);
