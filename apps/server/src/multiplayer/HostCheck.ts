// oxlint-disable effecttsgo/node-builtin-import -- reads the Linux account's own home, wherever HOME points.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Hidden entries that hold no logins, each with what may be in it. Everything else hidden is
 * refused rather than listed, since programs keep logins in more places than anyone can name.
 */
const HARMLESS: ReadonlyMap<string, ReadonlyArray<string> | null> = new Map([
  [".ssh", ["config", "authorized_keys"]],
  [".config", ["systemd"]],
  [".local", ["bin", "lib"]],
  ...[".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile"].map(
    (name) => [name, null] as const,
  ),
  ...[".zshrc", ".zprofile", ".zshenv", ".zlogin", ".hushlogin"].map(
    (name) => [name, null] as const,
  ),
]);

const canWrite = (path: string) => {
  try {
    NodeFS.accessSync(path, NodeFS.constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

const list = (path: string) => {
  try {
    return NodeFS.readdirSync(path);
  } catch {
    return [];
  }
};

/**
 * What is wrong with the home of the Linux account everyone's work runs as. Work is pointed at its
 * person's folder, but what ignores that ends up here, where it must find no login and leave none.
 */
export function accountHomeProblem(home: string, baseDir: string): string | null {
  const found = list(home).flatMap((name) => {
    const path = NodePath.join(home, name);
    if (!name.startsWith(".") || `${baseDir}/`.startsWith(`${path}/`)) return [];
    const allowed = HARMLESS.get(name);
    if (allowed === null) return [];
    if (allowed === undefined) return [path];
    return list(path).flatMap((entry) =>
      allowed.includes(entry) ? [] : [NodePath.join(path, entry)],
    );
  });
  const writable = [home, NodePath.join(home, ".ssh")].find(canWrite);
  if (found.length === 0 && writable === undefined) return null;
  const more = found.length > 6 ? ` and ${found.length - 6} more` : "";
  // Both at once: while the home is writable, programs put back what was moved out of it.
  return [
    ...(writable === undefined
      ? []
      : [
          `Run "sudo chown root: ${writable} && sudo chmod 755 ${writable}", so that no work can leave logins there.`,
        ]),
    ...(found.length === 0 ? [] : [`Move or delete ${found.slice(0, 6).join(", ")}${more}.`]),
    "Everyone's work runs as T3 Code's Linux account, so its home must hold no logins. Then start T3 Code again.",
  ].join(" ");
}

/**
 * Why nobody's work may start here, or null when it may. The host is changed outside T3 Code, so
 * this runs whenever the server starts.
 */
export const checkHost = Effect.fn("HostCheck.checkHost")(function* (
  sql: SqlClient.SqlClient,
  baseDir: string,
) {
  if ((yield* HostProcess.Platform) !== "linux")
    return "A shared environment needs T3 Code to run on Linux.";
  if (process.getuid?.() === 0) {
    return "T3 Code runs as root here. Run it as an account of its own.";
  }
  const [link] = yield* sql<{
    label: string;
  }>`SELECT label FROM peer_environment_links LIMIT 1`.pipe(Effect.orDie);
  if (link !== undefined) {
    return `This environment is linked to ${link.label}, so people here could work there. Unlink it, then start T3 Code again.`;
  }
  const { HOME = "" } = yield* HostProcess.Environment;
  const homes = new Set([NodeOS.userInfo().homedir, HOME]);
  for (const home of homes) {
    const problem = home === "" ? null : accountHomeProblem(home, baseDir);
    if (problem !== null) return problem;
  }
  return null;
});
