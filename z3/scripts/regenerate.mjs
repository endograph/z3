#!/usr/bin/env node
// Run from the repo root after merging the manifests, patches and server code.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const provider = "apps/server/src/provider";
const budget = `${provider}/agentContextBudget.json`;

if (import.meta.main) {
  const run = (command, ...args) =>
    NodeChildProcess.execFileSync(command, args, { stdio: "inherit" });
  run("pnpm", "install", "--lockfile-only", "--no-frozen-lockfile", "--ignore-scripts");
  run("pnpm", "install", "--frozen-lockfile");

  const test = ["test", "run", `${provider}/AgentContextBudget.test.ts`];
  const vp = "node_modules/.bin/vp";
  const result = NodeChildProcess.spawnSync(vp, [...test, "--reporter", import.meta.filename], {
    stdio: "inherit",
  });
  // A mismatch updates the file below. Always verify a failure with the ordinary reporter.
  if (result.status !== 0) run(vp, ...test);
}

// Vitest gives reporters the measured object with a trailing comma before the closing brace.
export default class BudgetReporter {
  onTestCaseResult(test) {
    const error = test.result().errors?.[0];
    if (!error?.message.includes("Set agentContextBudget.json")) return;
    const measured = JSON.parse(error.actual.replace(/,\s*}$/, "}"));
    NodeFS.writeFileSync(budget, JSON.stringify(measured, null, 2) + "\n");
  }
}
