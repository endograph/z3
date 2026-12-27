// oxlint-disable effecttsgo/node-builtin-import -- Node owns signal delivery and the process table read here.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  accountDescendants,
  registerLaunchAccount,
  signalAccountProcesses,
} from "@t3tools/shared/accountProcesses";
import { type ExecutionAccount, ExecutionIdentity } from "@t3tools/shared/executionIdentity";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

type Account = ExecutionAccount & { readonly osUser: string | null };

/** The account this fiber's commands run as, or undefined to run them as the server. */
const commandAccount = Effect.map(ExecutionIdentity, (account): Account | undefined =>
  account === undefined || account.osUser === undefined ? undefined : (account as Account),
);

export interface LinuxAccount {
  readonly name: string;
  readonly uid: number;
  readonly home: string;
  readonly shell: string;
}

export function readLinuxAccount(name: string): LinuxAccount | undefined {
  try {
    for (const line of NodeFS.readFileSync("/etc/passwd", "utf8").split("\n")) {
      const [user, , uid, , , home, shell] = line.split(":");
      if (user === name && uid !== undefined && home) {
        return { name, uid: Number(uid), home, shell: shell || "/bin/sh" };
      }
    }
  } catch {}
  return undefined;
}

// Only these reach another account: the server's environment holds the owner's logins, and the
// variables that point tools at the owner's configuration.
const PASSED_ENV =
  /^(?:TERM|TERM_PROGRAM|COLORTERM|FORCE_COLOR|NO_COLOR|LANG|LANGUAGE|LC_\w+|TZ|CI|GIT_(?:TERMINAL_PROMPT|OPTIONAL_LOCKS|PAGER|LITERAL_PATHSPECS)|ENABLE_TOOL_SEARCH|DISABLE_\w+|ELECTRON_RUN_AS_NODE|(?:https?|no|all)_proxy|(?:HTTPS?|NO|ALL)_PROXY|GH_PROMPT_DISABLED|DBUS_SESSION_BUS_ADDRESS)$/;
// These only when set for this command. What the server itself was started with stays with it.
const COMMAND_ENV =
  /^(?:T3(?:CODE)?_\w+|GIT_INDEX_FILE|CLAUDE_CODE_\w+|CLAUDE_AGENT_SDK_\w+|MCP_(?:TIMEOUT|TOOL_TIMEOUT|CONNECTION_\w+)|PORT)$/;
const SERVER_ONLY_ENV =
  /^(?:T3CODE_(?:HOME|DEV_\w+|OTLP_\w+|RELAY_\w+|CLERK_\w+)|CLAUDE_CODE_(?:OAUTH\w*|USE_\w+|API\w*)|\w*(?:TOKEN(?!S)|API_?KEY|SECRET|PASSWORD|CREDENTIAL|HEADERS)\w*)$/i;
/** Signs a provider's T3 tools in to the thread it runs, and to nothing else. */
const THREAD_TOKEN_ENV = "T3_MCP_BEARER_TOKEN";

type Env = Readonly<Record<string, string | Redacted.Redacted<string> | undefined>>;

const plain = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

export function memberEnvironment(env: Env): Record<string, string> {
  const passed: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const text = plain(value);
    const isPassed =
      PASSED_ENV.test(name) || (COMMAND_ENV.test(name) && text !== process.env[name]);
    if (!isPassed || (SERVER_ONLY_ENV.test(name) && name !== THREAD_TOKEN_ENV)) continue;
    // The server's session bus is its own; only the instruction to use none carries over.
    if (name === "DBUS_SESSION_BUS_ADDRESS" && text !== "disabled:") continue;
    // A proxy's address can carry a login.
    if (/_proxy$/i.test(name) && text.includes("@")) continue;
    passed[name] = text;
  }
  const inherited = gitSettings(process.env);
  const settings = gitSettings(env).filter(
    ([key, value], index) => key !== inherited[index]?.[0] || value !== inherited[index]?.[1],
  );
  for (const [index, [key, value]] of settings.entries()) {
    passed[`GIT_CONFIG_KEY_${index}`] = key;
    passed[`GIT_CONFIG_VALUE_${index}`] = value;
  }
  passed.GIT_CONFIG_COUNT = String(settings.length);
  return { ...passed, ...safeDirectory(passed) };
}

const gitSettingsCount = (env: Env) =>
  Number(env.GIT_CONFIG_COUNT === undefined ? 0 : plain(env.GIT_CONFIG_COUNT)) || 0;

/** Git settings given through the environment, where a header can hold a login. */
function gitSettings(env: Env) {
  const settings: Array<readonly [key: string, value: string]> = [];
  for (let index = 0; index < gitSettingsCount(env); index++) {
    const key = env[`GIT_CONFIG_KEY_${index}`];
    const value = env[`GIT_CONFIG_VALUE_${index}`];
    if (key === undefined || value === undefined) break;
    settings.push([plain(key), plain(value)]);
  }
  return settings;
}

/** The checkout belongs to the project, not to whoever cloned it. */
function safeDirectory(env: Env): Record<string, string> {
  const count = gitSettingsCount(env);
  return {
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "safe.directory",
    [`GIT_CONFIG_VALUE_${count}`]: "*",
  };
}

const isPrivateToServer = (path: string) => {
  const home = process.env.HOME;
  return (
    path.startsWith("/home/") ||
    path.startsWith("/root/") ||
    (!!home && home !== "/" && path.startsWith(`${home}/`))
  );
};

const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

// Runs after sudo has set HOME, so personal installs win and nothing resolves in the owner's home.
const ENTER_ACCOUNT = [
  `PATH="$HOME/.local/bin:$HOME/bin:$HOME/.npm-global/bin:$HOME/.bun/bin:$T3_MEMBER_PATH"`,
  "export PATH",
  "unset T3_MEMBER_PATH",
  "umask 0002",
  'exec "$@"',
].join("; ");

export function memberCommand(
  user: string,
  command: string,
  args: ReadonlyArray<string>,
  env: Env,
  /** How many descriptors the command is given, counting stdin, stdout and stderr. */
  descriptors = 3,
): {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Record<string, string>;
} {
  const path = env.PATH === undefined ? "" : plain(env.PATH);
  const passed = {
    ...memberEnvironment(env),
    T3_MEMBER_PATH: [
      ...path.split(":").filter((entry) => entry.startsWith("/") && !isPrivateToServer(entry)),
      ...SYSTEM_PATH.split(":"),
    ]
      .filter((entry, index, all) => all.indexOf(entry) === index)
      .join(":"),
  };
  return {
    command: "/usr/bin/sudo",
    args: [
      "-n",
      "-H",
      // sudo closes every descriptor past stderr unless told, and sudoers has to allow telling it.
      ...(descriptors > 3 ? ["-C", String(descriptors)] : []),
      "-u",
      user,
      `--preserve-env=${Object.keys(passed).join(",")}`,
      "--",
      "/bin/sh",
      "-c",
      ENTER_ACCOUNT,
      "t3-member",
      // A CLI the owner installed in their home is not the member's to run.
      NodePath.isAbsolute(command) && isPrivateToServer(command) && !isServerFile(command)
        ? NodePath.basename(command)
        : command,
      ...args,
    ],
    env: { ...passed, PATH: SYSTEM_PATH },
  };
}

// The server runs its own workers with its own runtime.
const isServerFile = (command: string) => command === process.execPath;

let checkoutsShared = false;
/**
 * Once people share checkouts, files in them belong to several accounts. Git refuses such a
 * checkout by default, and what the server itself writes there must stay writable for the group.
 */
export function shareCheckouts() {
  if (checkoutsShared) return;
  checkoutsShared = true;
  process.umask(0o002);
}

const sharedGit = (command: ChildProcess.Command): ChildProcess.Command => {
  if (
    !checkoutsShared ||
    command._tag !== "StandardCommand" ||
    command.options.shell ||
    NodePath.basename(command.command) !== "git"
  ) {
    return command;
  }
  const { env, extendEnv, ...options } = command.options;
  const base: Env = env === undefined ? process.env : extendEnv ? { ...process.env, ...env } : env;
  return ChildProcess.make(
    "/bin/sh",
    ["-c", 'umask 0002; exec "$0" "$@"', command.command, ...command.args],
    { ...options, env: { ...base, ...safeDirectory(base) }, extendEnv: false },
  );
};

const refused = (command: string, account: Account) =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "ChildProcess",
    method: "spawn",
    pathOrDescriptor: command,
    cause: new Error(
      account.problem ?? `${account.label} has no Linux account in this environment.`,
    ),
  });

const isAlive = (pid: number) => {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch {
    return false;
  }
};

const awaitExit = (running: () => boolean, grace: Duration.Input) =>
  Effect.sync(running).pipe(
    Effect.repeat({ while: (alive) => alive, schedule: Schedule.spaced("50 millis") }),
    Effect.timeoutOption(grace),
    Effect.map(Option.isSome),
  );

const stopTree = Effect.fnUntraced(function* (pid: number, signal: string, grace: Duration.Input) {
  const rows = accountDescendants(pid);
  if (rows.length === 0 && !isAlive(pid)) return;
  signalAccountProcesses(rows, signal);
  // Kept from the start: what a command leaves behind can be found under it no longer.
  const left = () => rows.filter((row) => isAlive(row.pid));
  if (yield* awaitExit(() => isAlive(pid) || left().length > 0, grace)) return;
  signalAccountProcesses([...left(), ...accountDescendants(pid)], "SIGKILL");
  yield* awaitExit(() => isAlive(pid), "2 seconds");
});

/** Ends what a removed person's agents and shells left running under this server. */
export const endAccount = Effect.fn("ExecutionIdentity.endAccount")(function* (
  name: string | null,
) {
  const linux = name === null ? undefined : readLinuxAccount(name);
  if (linux === undefined) return;
  const running = () => accountDescendants(process.pid).filter((row) => row.uid === linux.uid);
  yield* Effect.sync(() => {
    signalAccountProcesses(running(), "SIGKILL");
    return running().length;
  }).pipe(
    Effect.repeat({ while: (left) => left > 0, schedule: Schedule.spaced("200 millis") }),
    Effect.timeoutOption("5 seconds"),
  );
});

function rewrite(command: ChildProcess.Command, user: string): ChildProcess.Command {
  if (command._tag !== "StandardCommand") {
    return ChildProcess.pipeTo(
      rewrite(command.left, user),
      rewrite(command.right, user),
      command.options,
    );
  }
  const { shell, env, extendEnv, ...options } = command.options;
  const launch = memberCommand(
    user,
    shell ? (typeof shell === "string" ? shell : "/bin/sh") : command.command,
    shell ? ["-c", command.command] : command.args.map(plain),
    env === undefined ? process.env : extendEnv ? { ...process.env, ...env } : env,
    Math.max(3, ...Object.keys(options.additionalFds ?? {}).map((fd) => Number(fd.slice(2)) + 1)),
  );
  return ChildProcess.make(launch.command, launch.args, {
    ...options,
    // The server's home stands for "nowhere in particular", and may be closed to them.
    ...((options.cwd ?? process.cwd()) === process.env.HOME ? { cwd: "/" } : {}),
    env: launch.env,
    extendEnv: false,
  });
}

/** Runs every command of a fiber that has an identity as that person's Linux account. */
export const layerSpawner = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.gen(function* () {
    const base = yield* ChildProcessSpawner.ChildProcessSpawner;
    return ChildProcessSpawner.make(
      Effect.fnUntraced(function* (command) {
        const account = yield* commandAccount;
        if (account === undefined) return yield* base.spawn(sharedGit(command));
        const name = command._tag === "StandardCommand" ? command.command : "pipeline";
        const linux = account.osUser === null ? undefined : readLinuxAccount(account.osUser);
        if (linux === undefined) return yield* refused(name, account);
        registerLaunchAccount(linux.uid, linux.name);
        const handle = yield* base.spawn(rewrite(command, linux.name));
        // An ended command's ID can belong to a later one.
        const stop = (signal: string, grace: Duration.Input) =>
          handle.isRunning.pipe(
            Effect.orElseSucceed(() => false),
            Effect.flatMap((running) =>
              !running && isAlive(handle.pid) ? Effect.void : stopTree(handle.pid, signal, grace),
            ),
          );
        // Runs before the spawner's own cleanup, whose signals sudo would not get.
        yield* Effect.addFinalizer(() => stop("SIGTERM", "3 seconds"));
        return ChildProcessSpawner.makeHandle({
          ...handle,
          kill: (options) =>
            stop(String(options?.killSignal ?? "SIGTERM"), options?.forceKillAfter ?? "5 seconds"),
        });
      }),
    );
  }),
);

/** The same for callers that hold a spawn function instead of a fiber, such as the Claude SDK. */
export const bindLaunch = <
  Options extends {
    readonly env?: NodeJS.ProcessEnv | undefined;
    readonly stdio: ReadonlyArray<unknown>;
  },
  Child,
>(
  launch: (command: string, args: ReadonlyArray<string>, options: Options) => Child,
) =>
  Effect.map(commandAccount, (account): typeof launch => {
    if (account === undefined) return launch;
    return (command, args, options) => {
      const linux = account.osUser === null ? undefined : readLinuxAccount(account.osUser);
      if (linux === undefined) throw refused(command, account);
      registerLaunchAccount(linux.uid, linux.name);
      const member = memberCommand(
        linux.name,
        command,
        args,
        options.env ?? process.env,
        options.stdio.length,
      );
      return launch(member.command, member.args, { ...options, env: member.env });
    };
  });

/** Personal shells: the account's own login shell instead of the server's. */
export const layerPty = Layer.effect(
  PtyAdapter.PtyAdapter,
  Effect.gen(function* () {
    const base = yield* PtyAdapter.PtyAdapter;
    return PtyAdapter.PtyAdapter.of({
      spawn: Effect.fnUntraced(function* (input) {
        const account = yield* commandAccount;
        if (account === undefined) return yield* base.spawn(input);
        const linux = account.osUser === null ? undefined : readLinuxAccount(account.osUser);
        if (linux === undefined) {
          return yield* new PtyAdapter.PtySpawnError({
            adapter: "node-pty",
            shell: input.shell,
            cause: refused(input.shell, account),
          });
        }
        registerLaunchAccount(linux.uid, linux.name);
        const sameShell = NodePath.basename(linux.shell) === NodePath.basename(input.shell);
        const launch = memberCommand(
          linux.name,
          linux.shell,
          sameShell ? (input.args ?? []) : [],
          input.env,
        );
        const pty = yield* base.spawn({
          ...input,
          shell: launch.command,
          args: [...launch.args],
          env: { ...launch.env, SHELL: linux.shell },
        });
        // Activity checks look for children of the shell, not of the sudo in front of it.
        const shell = yield* Effect.sync(() => accountDescendants(pty.pid)[0]?.pid).pipe(
          Effect.repeat({
            while: (pid) => pid === undefined && isAlive(pty.pid),
            schedule: Schedule.spaced("20 millis"),
          }),
          Effect.timeoutOption("2 seconds"),
        );
        return {
          pid: Option.getOrUndefined(shell) ?? pty.pid,
          device: pty.device,
          write: (data) => pty.write(data),
          resize: (cols, rows) => pty.resize(cols, rows),
          kill: (signal) => signalAccountProcesses(accountDescendants(pty.pid), signal ?? "SIGHUP"),
          onData: (callback) => pty.onData(callback),
          onExit: (callback) => pty.onExit(callback),
        };
      }),
    });
  }),
);

const setAccess = (args: ReadonlyArray<string>) =>
  Effect.callback<boolean>((resume) => {
    NodeChildProcess.execFile("setfacl", [...args], { cwd: "/" }, (error) =>
      resume(Effect.succeed(error === null)),
    );
  });

/** Lets a person's commands use the scratch folders the server makes for them, such as a Git index. */
export const layerFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const base = yield* FileSystem.FileSystem;
    const share = Effect.fnUntraced(function* (path: string, isFolder: boolean) {
      const osUser = (yield* commandAccount)?.osUser;
      if (typeof osUser !== "string") return;
      const folder = isFolder ? path : NodePath.dirname(path);
      const server = process.getuid?.() ?? 0;
      yield* setAccess(["-m", `u:${osUser}:rwX,d:u:${osUser}:rwX,d:u:${server}:rwX`, folder]);
      if (!isFolder) yield* setAccess(["-m", `u:${osUser}:rw`, path]);
    });
    return FileSystem.make({
      ...base,
      makeTempDirectory: (options) =>
        base.makeTempDirectory(options).pipe(Effect.tap((path) => share(path, true))),
      makeTempDirectoryScoped: (options) =>
        base.makeTempDirectoryScoped(options).pipe(Effect.tap((path) => share(path, true))),
      makeTempFile: (options) =>
        base.makeTempFile(options).pipe(Effect.tap((path) => share(path, false))),
      makeTempFileScoped: (options) =>
        base.makeTempFileScoped(options).pipe(Effect.tap((path) => share(path, false))),
    });
  }),
);

export interface EnvironmentFolders {
  readonly stateDir: string;
  readonly dbPath: string;
  readonly attachmentsDir: string;
  readonly worktreesDir: string;
}

/** Lets an account create worktrees, a person's also read message attachments, and nothing else. */
const openFolders = Effect.fn("ExecutionIdentity.openFolders")(function* (
  osUser: string,
  { stateDir, attachmentsDir, worktreesDir }: EnvironmentFolders,
  isPerson: boolean,
) {
  const closed = yield* Effect.sync(() =>
    NodeFS.readdirSync(stateDir)
      .map((name) => NodePath.join(stateDir, name))
      .filter((path) => !isPerson || path !== attachmentsDir),
  );
  yield* setAccess(["-m", `u:${osUser}:---`, "--", ...closed]);
  yield* setAccess([
    "-m",
    `u:${osUser}:${isPerson ? "--x" : "---"},d:u:${osUser}:---`,
    "--",
    stateDir,
  ]);
  if (isPerson) {
    yield* setAccess(["-R", "-m", `u:${osUser}:rX,d:u:${osUser}:rX`, "--", attachmentsDir]);
  }
  yield* setAccess(["-m", `u:${osUser}:rwx,d:u:${osUser}:rwx`, "--", worktreesDir]);
});

// Runs as the account, so it sees what that person's agent would. Prints what is wrong, if anything.
const CHECK_ACCOUNT = [
  "read -r one <&3 && read -r two <&4 || { echo descriptors; exit; }",
  "sudo -n -l >/dev/null 2>&1 && { echo sudo; exit; }",
  '[ -r "$1" ] && { echo data; exit; }',
  "shift",
  'for folder in "$@"; do',
  '  [ ! -d "$folder" ] || [ -r "$folder" -a -w "$folder" -a -x "$folder" ] || { echo "folder $folder"; exit; }',
  "done",
].join("\n");

/**
 * Why the server may not run work as `name`, or null when it may. Checked before the account is
 * used and again when the server starts, since the host can change in between.
 */
export const accountProblem = Effect.fn("ExecutionIdentity.accountProblem")(function* (
  name: string,
  folders: EnvironmentFolders,
  checkouts: ReadonlyArray<string>,
  isPerson: boolean,
) {
  const linux = readLinuxAccount(name);
  if (linux === undefined) return `There is no Linux account "${name}" on this host.`;
  if (linux.uid === 0 || linux.uid === process.getuid?.()) {
    return `"${name}" is the account T3 Code or the system runs as. Create a separate one.`;
  }
  if (!(yield* setAccess(["--version"]))) return "Install the acl package, which has setfacl.";
  yield* openFolders(name, folders, isPerson);
  const found = yield* Effect.callback<string | null>((resume) => {
    const launch = memberCommand(
      name,
      "/bin/sh",
      [
        "-c",
        CHECK_ACCOUNT,
        "t3-check",
        folders.dbPath,
        folders.worktreesDir,
        ...checkouts.flatMap((path) => [path, NodePath.join(path, ".git")]),
      ],
      {},
      5,
    );
    const child = NodeChildProcess.spawn(launch.command, launch.args, {
      cwd: "/",
      env: launch.env,
      timeout: 15_000,
      stdio: ["ignore", "pipe", "ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (data) => (output += String(data)));
    for (const input of child.stdio.slice(3)) {
      input?.on("error", () => {});
      if (input !== null && input !== undefined && "end" in input) input.end("ready\n");
    }
    child.on("error", () => resume(Effect.succeed(null)));
    child.on("close", (code) => resume(Effect.succeed(code === 0 ? output.trim() : null)));
  });
  if (found === null || found === "descriptors") {
    return `T3 Code cannot run commands as "${name}". Check the two sudoers lines for its account.`;
  }
  if (found === "sudo") {
    return `"${name}" can use sudo without a password, so it could act as anyone here. Remove that right.`;
  }
  if (found === "data") return `"${name}" can read T3 Code's own data in ${folders.stateDir}.`;
  if (found.startsWith("folder ")) {
    return `"${name}" cannot read and write ${found.slice("folder ".length)}.`;
  }
  return null;
});
