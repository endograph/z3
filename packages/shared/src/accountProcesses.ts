// oxlint-disable effecttsgo/node-builtin-import -- Node owns signal delivery and the process table read here.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

export interface AccountProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly uid: number;
}

// Which uids commands were started as, by login name. Empty unless an environment is shared, so
// elsewhere a signal is never more than process.kill.
const launchAccounts = new Map<number, string>();
export const registerLaunchAccount = (uid: number, name: string) =>
  void launchAccounts.set(uid, name);

function processTable(): ReadonlyArray<AccountProcess> {
  const rows: AccountProcess[] = [];
  for (const entry of NodeFS.readdirSync("/proc")) {
    const pid = Number(entry);
    if (!Number.isInteger(pid)) continue;
    try {
      const stat = NodeFS.readFileSync(`/proc/${entry}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (fields[0] === "Z") continue;
      rows.push({
        pid,
        ppid: Number(fields[1]),
        pgid: Number(fields[2]),
        uid: NodeFS.statSync(`/proc/${entry}`).uid,
      });
    } catch {}
  }
  return rows;
}

/** What people's accounts run below `pid`, and in its group: a command can end before its children. */
export function accountDescendants(pid: number): ReadonlyArray<AccountProcess> {
  const table = processTable();
  const found = new Map<number, AccountProcess>();
  const visit = (row: AccountProcess) => {
    if (found.has(row.pid)) return;
    found.set(row.pid, row);
    for (const child of table) if (child.ppid === row.pid) visit(child);
  };
  for (const row of table) if (row.pgid === pid || row.ppid === pid) visit(row);
  found.delete(pid);
  return [...found.values()].filter((row) => launchAccounts.has(row.uid));
}

/**
 * sudo itself belongs to root and exits with the command it runs, so a signal to it, or to its
 * group, means what runs below it.
 */
function accountTargets(target: number): ReadonlyArray<AccountProcess> {
  const table = processTable();
  const selected = new Map<number, AccountProcess>();
  const visit = (row: AccountProcess) => {
    if (selected.has(row.pid)) return;
    selected.set(row.pid, row);
    if (row.uid === 0) for (const child of table) if (child.ppid === row.pid) visit(child);
  };
  for (const row of table) if (target < 0 ? row.pgid === -target : row.pid === target) visit(row);
  return [...selected.values()].filter((row) => launchAccounts.has(row.uid));
}

/** Signals each process as the account it belongs to; the kernel refuses it from the server. */
export function signalAccountProcesses(rows: ReadonlyArray<AccountProcess>, signal: string) {
  const pidsByUser = new Map<string, string[]>();
  for (const row of rows) {
    const user = launchAccounts.get(row.uid);
    if (user !== undefined) {
      pidsByUser.set(user, [...(pidsByUser.get(user) ?? []), String(row.pid)]);
    }
  }
  for (const [user, pids] of pidsByUser) {
    NodeChildProcess.spawn(
      "/usr/bin/sudo",
      ["-n", "-u", user, "--", "/bin/kill", "-s", signal.replace(/^SIG/, ""), "--", ...pids],
      { stdio: "ignore", cwd: "/" },
    ).on("error", () => {});
  }
}

/** `process.kill` for a process or `-group` this server launched, whichever account it runs as. */
export function signalLaunched(target: number, signal: NodeJS.Signals | 0): void {
  try {
    process.kill(target, signal);
  } catch (error) {
    if (launchAccounts.size === 0 || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    const rows = accountTargets(target);
    if (rows.length === 0) throw error;
    if (signal !== 0) signalAccountProcesses(rows, signal);
  }
}
