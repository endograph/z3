// oxlint-disable effecttsgo/node-builtin-import -- Effect's file system cannot ask whether a file may be run.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { CurrentPerson, type Person } from "../multiplayer/CurrentPerson.ts";
import * as PersonalAccounts from "../multiplayer/PersonalAccounts.ts";
import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";

/** In T3 Code's data folder: the owner's own program to start agents and terminals through. */
const LAUNCHER = "launcher";

/** One process of these serves many threads, so it starts without naming one. */
const NAMES_NO_THREAD: ReadonlySet<string> = new Set([
  "opencode",
  "opencode-service",
  "cursor-sdk",
]);

const LABEL_SCRIPT =
  'export T3_PERSON="$1" T3_PERSON_NAME="$2"; shift 2; while [ "$1" != -- ]; do export "$1"; shift; done; shift; exec "$@"';
const REFUSE_SCRIPT = 'echo "$1" >&2; exit 126';

const launcherProblem = (path: string) =>
  `The launcher ${path} cannot run. Check that it is an executable file whose interpreter is installed, or take it away to start agents and terminals without it.`;

/** The system names a missing interpreter only in the exit code of the start that failed. */
const interpreterOf = async (path: string) => {
  const file = await NodeFSP.open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(256), 0, 256, 0);
    return /^#!\s*(\S+)/.exec(buffer.toString("latin1", 0, bytesRead))?.[1];
  } finally {
    await file.close();
  }
};

const canRun = async (path: string) => {
  try {
    await NodeFSP.access(path, NodeFS.constants.X_OK);
    if (!(await NodeFSP.stat(path)).isFile()) return false;
    const interpreter = await interpreterOf(path).catch(() => undefined);
    if (interpreter !== undefined) await NodeFSP.access(interpreter, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const findLauncher = (path: string) =>
  Effect.promise(async () => {
    try {
      await NodeFSP.lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    }
    return { path, problem: (await canRun(path)) ? undefined : launcherProblem(path) };
  });

/** Creates the folders `claude` and `codex` keep this person's sign-in in, and names them. */
const personalFolders = Effect.fnUntraced(function* (
  stateDir: string,
  person: Person,
  env: NodeJS.ProcessEnv | undefined,
) {
  const path = yield* Path.Path;
  const own = PersonalAccounts.signInFolders(path, stateDir, person.id);
  return yield* Effect.forEach(own.folders, ({ variable, folder }) => {
    const given = env?.[variable];
    // Another of the person's sign-ins, which the agent or terminal was started for.
    if (given?.startsWith(own.directory + path.sep)) return Effect.succeed(`${variable}=${given}`);
    return Effect.promise(() => NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 })).pipe(
      Effect.as(`${variable}=${folder}`),
    );
  });
});

/** Why this environment's agents cannot start, asked before one opens so that its thread says it. */
export const findProblem = Effect.fn("AgentLaunch.findProblem")(function* (baseDir: string) {
  const path = yield* Path.Path;
  return (yield* findLauncher(path.join(baseDir, LAUNCHER)))?.problem;
});

/**
 * Every agent and terminal starts through `AgentScope.wrap`, which makes it the one place to name
 * the person in a commons, with their own sign-ins, and to put the owner's launcher in
 * front of the command. What T3 Code starts for itself passes unchanged. `docs/user/share-with-people.md` lists what is covered.
 */
export const layer = Layer.effect(
  AgentScope,
  Effect.gen(function* () {
    const base = yield* AgentScope;
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const platform = yield* HostProcess.Platform;
    const environment = yield* HostProcess.Environment;
    const path = yield* Path.Path;
    const { baseDir, stateDir } = yield* ServerConfig.ServerConfig;
    const launcherPath = path.join(baseDir, LAUNCHER);

    return {
      ...base,
      wrap: Effect.fn("AgentLaunch.wrap")(function* (input) {
        if (
          !NAMES_NO_THREAD.has(input.name) &&
          !(input.name === "acp" && input.shared) &&
          (input.threadId ?? input.env?.[AGENT_THREAD_ENV]) === undefined
        ) {
          return yield* base.wrap(input);
        }
        const launcher = yield* findLauncher(launcherPath);
        const person = yield* CurrentPerson;
        if (launcher === undefined && person === undefined) return yield* base.wrap(input);
        const runScript = (script: string, args: ReadonlyArray<string>) =>
          base.wrap({ ...input, command: "/bin/sh", args: ["-c", script, "t3-agent", ...args] });
        if (launcher?.problem !== undefined) {
          return yield* runScript(REFUSE_SCRIPT, [launcher.problem]);
        }
        const command = yield* resolveCommandPath(input.command, {
          env: input.env ?? environment,
        }).pipe(
          Effect.provideContext(context),
          Effect.provideService(HostProcess.Platform, platform),
        );
        // It cannot start either way, and the error then names it rather than the launcher.
        if (command === null) return yield* base.wrap(input);
        const launch = [command, ...input.args];
        if (launcher !== undefined) launch.unshift(launcher.path);
        if (person !== undefined) {
          const folders = yield* personalFolders(stateDir, person, input.env).pipe(
            Effect.provideService(Path.Path, path),
          );
          return yield* runScript(LABEL_SCRIPT, [
            person.id,
            person.name,
            ...folders,
            "--",
            ...launch,
          ]);
        }
        return yield* base.wrap({ ...input, command: launch[0]!, args: launch.slice(1) });
      }),
    };
  }),
);
