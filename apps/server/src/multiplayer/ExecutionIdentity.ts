// oxlint-disable effecttsgo/node-builtin-import -- Node owns signal delivery and the process table read here.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type ExecutionAccount,
  ExecutionIdentity,
  ExecutionThread,
  runAs,
} from "@t3tools/shared/executionIdentity";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** Names the person a process works for. Everything it starts inherits it. */
const PERSON_ENV = "T3_PERSON";
const THREAD_ENV = "T3CODE_THREAD_ID";

// Only these reach a person's work: the server's environment can hold the owner's logins, and
// variables that point tools at someone else's configuration.
const PASSED_ENV =
  /^(?:USER|LOGNAME|SHELL|TERM|TERM_PROGRAM|COLORTERM|FORCE_COLOR|NO_COLOR|LANG|LANGUAGE|LC_\w+|TZ|CI|GIT_(?:TERMINAL_PROMPT|OPTIONAL_LOCKS|PAGER|LITERAL_PATHSPECS)|ENABLE_TOOL_SEARCH|DISABLE_\w+|ELECTRON_RUN_AS_NODE|(?:https?|no|all)_proxy|(?:HTTPS?|NO|ALL)_PROXY|GH_PROMPT_DISABLED)$/;
// These only when set for this command. What the server itself was started with stays with it.
const COMMAND_ENV =
  /^(?:T3(?:CODE)?_\w+|GIT_(?:INDEX_FILE|(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE))|CLAUDE_CODE_\w+|CLAUDE_AGENT_SDK_\w+|MCP_(?:TIMEOUT|TOOL_TIMEOUT|CONNECTION_\w+)|OPENCODE_SERVER_PASSWORD|PORT)$/;
const SERVER_ONLY_ENV =
  /^(?:T3CODE_(?:HOME|DEV_\w+|OTLP_\w+|RELAY_\w+|CLERK_\w+)|CLAUDE_CODE_(?:OAUTH\w*|USE_\w+|API\w*)|\w*(?:TOKEN(?!S)|API_?KEY|SECRET|PASSWORD|CREDENTIAL|HEADERS)\w*)$/i;
/** T3 Code makes these for one agent: its T3 tools' access to its thread, and its own port's lock. */
const AGENT_SECRET_ENV: ReadonlySet<string> = new Set([
  "T3_MCP_BEARER_TOKEN",
  "OPENCODE_SERVER_PASSWORD",
]);

type Env = Readonly<Record<string, string | Redacted.Redacted<string> | undefined>>;

const plain = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/** Git settings given through the environment, where a header can hold a login. */
function gitSettings(env: Env) {
  const settings: Array<readonly [key: string, value: string]> = [];
  const count = Number(env.GIT_CONFIG_COUNT === undefined ? 0 : plain(env.GIT_CONFIG_COUNT)) || 0;
  for (let index = 0; index < count; index++) {
    const key = env[`GIT_CONFIG_KEY_${index}`];
    const value = env[`GIT_CONFIG_VALUE_${index}`];
    if (key === undefined || value === undefined) break;
    settings.push([plain(key), plain(value)]);
  }
  return settings;
}

const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
/** Sockets of tmux, screen and other per-user services, which otherwise go by the Linux account. */
const RUN_FOLDER = ".run";

/** What a command of this person gets instead of the server's environment. */
export function personEnvironment(
  { memberId, home }: { readonly memberId: string; readonly home: string },
  env: Env,
  threadId?: string,
): Record<string, string> {
  const passed: Record<string, string> = threadId === undefined ? {} : { [THREAD_ENV]: threadId };
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const text = plain(value);
    const isPassed =
      PASSED_ENV.test(name) || (COMMAND_ENV.test(name) && text !== process.env[name]);
    if (!isPassed || (SERVER_ONLY_ENV.test(name) && !AGENT_SECRET_ENV.has(name))) continue;
    // A proxy's address can carry a login.
    if (/_proxy$/i.test(name) && text.includes("@")) continue;
    passed[name] = text;
  }
  const inherited = gitSettings(process.env);
  const settings = [
    ...gitSettings(env).filter(
      ([key, value], index) => key !== inherited[index]?.[0] || value !== inherited[index]?.[1],
    ),
    // Git would otherwise make up one author for everyone from the Linux account.
    ["user.useConfigOnly", "true"] as const,
  ];
  for (const [index, [key, value]] of settings.entries()) {
    passed[`GIT_CONFIG_KEY_${index}`] = key;
    passed[`GIT_CONFIG_VALUE_${index}`] = value;
  }
  const run = `${home}/${RUN_FOLDER}`;
  return {
    ...passed,
    GIT_CONFIG_COUNT: String(settings.length),
    HOME: home,
    PATH: [
      ...["/.local/bin", "/bin", "/.npm-global/bin", "/.bun/bin"].map((folder) => home + folder),
      env.PATH ? plain(env.PATH) : SYSTEM_PATH,
    ].join(":"),
    XDG_RUNTIME_DIR: run,
    TMUX_TMPDIR: run,
    SCREENDIR: run,
    // Spelled like this on purpose: for its default folder gpg uses the account's one agent.
    GNUPGHOME: `${home}/./.gnupg`,
    DBUS_SESSION_BUS_ADDRESS: "disabled:",
    [PERSON_ENV]: memberId,
  };
}

/** Makes the folder that is a person's home, if it is not there yet. */
export const makeHome = (home: string) =>
  Effect.sync(() => {
    for (const folder of ["", RUN_FOLDER, ".ssh", ".gnupg"]) {
      const path = NodePath.join(home, folder);
      NodeFS.mkdirSync(path, { recursive: true, mode: 0o700 });
      NodeFS.chmodSync(path, 0o700);
    }
  });

let serverHome: string | undefined;
/**
 * Gives the server's own commands a home without logins. The Linux account's cannot be written,
 * and some CLIs do not start without one they can write.
 */
export const useServerHome = (home: string) => {
  serverHome = home;
};

const refused = (command: string, account: ExecutionAccount) =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "ChildProcess",
    method: "spawn",
    pathOrDescriptor: command,
    cause: new Error(account.problem ?? `${account.label} has no folder in this environment.`),
  });

/** The environment for a command of this fiber, or undefined to leave it as it is. */
const environmentFor = Effect.fnUntraced(function* (command: string) {
  const account = yield* ExecutionIdentity;
  if (account?.home === null) return yield* refused(command, account);
  if (account?.home !== undefined) {
    const { memberId, home } = account;
    const threadId = yield* ExecutionThread;
    return (env: Env) => personEnvironment({ memberId, home }, env, threadId);
  }
  if (serverHome === undefined) return undefined;
  const home = serverHome;
  return (env: Env) => (env.HOME === process.env.HOME ? { ...env, HOME: home } : env);
});

function withEnvironment(
  command: ChildProcess.Command,
  environment: (env: Env) => Env,
): ChildProcess.Command {
  if (command._tag !== "StandardCommand") {
    return ChildProcess.pipeTo(
      withEnvironment(command.left, environment),
      withEnvironment(command.right, environment),
      command.options,
    );
  }
  const { env, extendEnv } = command.options;
  return ChildProcess.make(command.command, command.args, {
    ...command.options,
    env: environment(
      env === undefined ? process.env : extendEnv ? { ...process.env, ...env } : env,
    ),
    extendEnv: false,
  });
}

/** Runs every command of a fiber that has an identity with that person's home and logins. */
export const layerSpawner = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.map(ChildProcessSpawner.ChildProcessSpawner, (base) =>
    ChildProcessSpawner.make(
      Effect.fnUntraced(function* (command) {
        const environment = yield* environmentFor(
          command._tag === "StandardCommand" ? command.command : "pipeline",
        );
        return yield* base.spawn(
          environment === undefined ? command : withEnvironment(command, environment),
        );
      }),
    ),
  ),
);

/** For callers that start commands later and outside this fiber, such as the Claude SDK. */
export const boundSpawner = (base: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  Effect.map(ExecutionIdentity, (account) =>
    ChildProcessSpawner.make((command) => base.spawn(command).pipe(runAs(account))),
  );

export const layerPty = Layer.effect(
  PtyAdapter.PtyAdapter,
  Effect.map(PtyAdapter.PtyAdapter, (base) =>
    PtyAdapter.PtyAdapter.of({
      spawn: Effect.fnUntraced(function* (input) {
        const environment = yield* environmentFor(input.shell).pipe(
          Effect.mapError(
            (cause) =>
              new PtyAdapter.PtySpawnError({ adapter: "node-pty", shell: input.shell, cause }),
          ),
        );
        return yield* base.spawn(
          environment === undefined
            ? input
            : { ...input, env: environment(input.env) as NodeJS.ProcessEnv },
        );
      }),
    }),
  ),
);

const read = (path: string) => {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Every process of a person: those with their label, and what those started. Programs that hide
 * their environment, as gpg-agent does, are known by the person's folder in their command line.
 */
export function processesOf(memberId: string, home: string): ReadonlyArray<number> {
  const found = new Set<number>();
  const rest = new Map<number, number>();
  for (const name of NodeFS.readdirSync("/proc")) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    const stat = read(`/proc/${pid}/stat`);
    const [state, parent] = stat?.slice(stat.lastIndexOf(")") + 2).split(" ") ?? [];
    if (state === undefined || state === "Z") continue;
    const environment = read(`/proc/${pid}/environ`);
    const person = environment?.split("\0").find((entry) => entry.startsWith(`${PERSON_ENV}=`));
    const isTheirs =
      person === undefined
        ? !environment?.includes("=") && read(`/proc/${pid}/cmdline`)?.includes(`${home}/`) === true
        : person === `${PERSON_ENV}=${memberId}`;
    if (isTheirs) found.add(pid);
    else if (person === undefined) rest.set(pid, Number(parent));
  }
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const [pid, parent] of rest) if (found.has(parent)) found.add(pid);
  }
  return [...found];
}

/** Ends what a removed person's agents and shells left running, detached or not. */
export const endPerson = Effect.fn("ExecutionIdentity.endPerson")(function* (
  memberId: string,
  home: string,
) {
  if ((yield* HostProcess.Platform) !== "linux") return;
  yield* Effect.sync(() => {
    const running = processesOf(memberId, home);
    for (const pid of running) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    return running.length;
  }).pipe(
    Effect.repeat({ while: (left) => left > 0, schedule: Schedule.spaced("100 millis") }),
    Effect.timeoutOption("5 seconds"),
  );
});
