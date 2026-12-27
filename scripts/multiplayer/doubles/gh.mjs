#!/usr/bin/env node
/** MOCK GitHub CLI: signed in as whoever $HOME/.gh-double/token names, and logs each call there. */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const state = NodePath.join(process.env.HOME ?? "/nonexistent", ".gh-double");
const args = process.argv.slice(2);
let token = null;
try {
  token = NodeFS.readFileSync(NodePath.join(state, "token"), "utf8").trim();
} catch {}
try {
  NodeFS.mkdirSync(state, { recursive: true });
  NodeFS.appendFileSync(
    NodePath.join(state, "log.ndjson"),
    `${JSON.stringify({ at: new Date().toISOString(), user: NodeOS.userInfo().username, args, token })}\n`,
  );
} catch {}

const login = token?.replace(/^token-of-/, "");
const [command, subcommand] = args;
if (command === "--version" || command === "version") {
  console.log("gh version 2.80.0 (double)");
} else if (token === null) {
  console.error("You are not logged into any GitHub hosts. To log in, run: gh auth login");
  process.exitCode = 1;
} else if (command === "auth" && subcommand === "token") {
  console.log(token);
} else if (command === "auth" && subcommand === "status") {
  console.log(
    args.includes("--json")
      ? JSON.stringify({
          hosts: { "github.com": [{ state: "success", active: true, host: "github.com", login }] },
        })
      : `github.com\n  ✓ Logged in to github.com account ${login} (keyring)\n  - Active account: true`,
  );
} else if (command === "api" && args.includes("user")) {
  console.log(JSON.stringify({ login }));
} else {
  console.error(`gh double: "${args.join(" ")}" is not mocked`);
  process.exitCode = 1;
}
