// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- A lab script drives real processes and sockets.
/**
 * A disposable commons on one Linux machine: its own repository, remote, database and
 * mocked provider, GitHub CLI, GitHub API and ssh. The server, its account's home, sockets, Git
 * and processes are real, and all run as the Linux account that starts the script.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  CommandId,
  type EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import {
  type MemberId,
  type MultiplayerAction,
  type MultiplayerActionResult,
  OWNER_MEMBER_ID,
} from "@t3tools/contracts/multiplayer";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const REPO = NodePath.resolve(import.meta.dirname, "../..");
const DOUBLES = NodePath.join(import.meta.dirname, "doubles");
const FIXTURES = NodePath.join(REPO, "apps/server/testkit/fixtures/queued_turn");

/** The doubles stand behind T3 Code's own Codex and Claude adapters. */
export const providers = {
  codex: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
  claude: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-6" },
};

/** Turned off, so nothing here reaches one that happens to be installed. */
const REAL_PROVIDERS = ["cursor", "githubCopilot", "muse", "pi", "opencode", "antigravity"];

export const people = [
  { user: "alice", name: "Alice" },
  { user: "bob", name: "Bob" },
] as const;
export type Person = (typeof people)[number]["user"];

/** The Git author and GitHub token everybody's work uses. */
export const TEAM = {
  user: "team",
  token: "token-of-team",
  author: "Team <team@lab.invalid>",
};

/** In the default folders and the server's environment, where only a personal one may use it. */
export const PLANTED = "planted";

/** Multiplies every timeout, for a busy machine. */
export const patience = Number(process.env.LAB_PATIENCE ?? 1);

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until<A>(
  what: string,
  read: () => A | undefined | false | null | Promise<A | undefined | false | null>,
  seconds = 60,
): Promise<A> {
  for (const deadline = Date.now() + seconds * patience * 1000; ;) {
    const value = await read();
    if (value !== undefined && value !== false && value !== null) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}

/** An address in Tailscale's range that only this machine's loopback interface has. */
export const TAILNET = "fd7a:115c:a1e0::7a33";
export const takeTailnetAddress = () =>
  execFile("sudo", ["-n", "ip", "-6", "addr", "replace", `${TAILNET}/128`, "dev", "lo"]);

const sh = async (command: string, home: string) => {
  const { stdout } = await execFile("/bin/bash", ["-c", `cd ~ && ${command}`], {
    cwd: "/",
    env: { PATH: process.env.PATH, LANG: process.env.LANG, HOME: home },
    maxBuffer: 1e8,
  });
  return stdout.trim();
};

const readLog = <A>(text: string): ReadonlyArray<A> =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as A);

export interface AgentRecord {
  readonly event: "launch" | "prompt" | "instructions" | "tools" | "sign-in" | "sign-out";
  readonly provider: string;
  /** The account folder it used, and who that is signed in as. */
  readonly folder: string;
  readonly login: string | null;
  readonly person?: string;
  readonly name?: string;
  readonly thread?: string;
  readonly home: string;
  readonly session: string;
  readonly text: string;
  readonly pid: number;
  readonly cwd: string;
}
export class Lab {
  readonly dir: string;
  readonly port: number;
  readonly host: string;
  /** The checkout whose server runs. */
  repo = REPO;
  server: NodeChildProcess.ChildProcess | undefined;
  /** Who each name stands for now; someone added again is somebody new. */
  readonly members = new Map<Person, MemberId>();
  constructor(dir: string, port: number, host = "127.0.0.1") {
    this.dir = dir;
    this.port = port;
    this.host = host;
  }
  get origin() {
    return `http://${this.host.includes(":") ? `[${this.host}]` : this.host}:${this.port}`;
  }
  get project() {
    return NodePath.join(this.dir, "project");
  }
  get home() {
    return NodePath.join(this.dir, "t3");
  }
  /** Stands in for the home of the server's account. */
  get accountHome() {
    return NodePath.join(this.dir, "account");
  }
  log = (name: "ssh" | "github" | "agent") => {
    const file = NodePath.join(this.dir, `${name}.ndjson`);
    return NodeFS.existsSync(file)
      ? readLog<Record<string, unknown>>(NodeFS.readFileSync(file, "utf8"))
      : [];
  };

  /** Starts over: a fresh directory, repository and remote, and an account that is signed in. */
  async prepare() {
    this.members.clear();
    NodeFS.mkdirSync(this.dir, { recursive: true });
    await sh(`chmod -R u+rwX '${this.dir}' && rm -rf '${this.dir}'`, "/");
    for (const folder of [this.accountHome, NodePath.join(this.home, "userdata")])
      NodeFS.mkdirSync(folder, { recursive: true });
    await sh(
      [
        `cd '${this.dir}'`,
        `cp -r '${DOUBLES}' doubles`,
        "chmod 755 doubles/*",
        "for name in gh codex claude; do cp doubles/$name.mjs doubles/$name; done",
        `for name in codex claude; do cp '${FIXTURES}'/\${name}_transcript.ndjson doubles/$name.ndjson; done`,
        "git init -q --bare --initial-branch=main origin.git",
        "git init -q --initial-branch=main project",
        "cd project",
        `git config core.sshCommand '${this.dir}/doubles/ssh.mjs'`,
        "git config ssh.variant simple",
        "git remote add origin git@github.com:z3-lab/sample.git",
        "echo 'A disposable project.' > README.md",
        `printf '%s\\n' 'const http = require("node:http");' 'http.createServer((_, answer) => answer.end("hello")).listen(${this.port + 1}, "127.0.0.1", () => console.log("Listening for " + process.env.T3_PERSON_NAME));' > server.cjs`,
        "git add .",
        "git -c user.name=Lab -c user.email=lab@lab.invalid commit -qm 'Initial commit'",
        "git push -q -u origin main",
        `rm '${this.dir}/ssh.ndjson'`,
      ].join(" && "),
      this.accountHome,
    );
    NodeFS.writeFileSync(
      NodePath.join(this.home, "userdata/settings.json"),
      JSON.stringify({
        providerInstances: Object.fromEntries(
          REAL_PROVIDERS.map((driver) => [driver, { driver, enabled: false }]),
        ),
      }),
    );
    await this.as(
      [
        "mkdir -p .claude .codex .gh-double",
        `echo '${PLANTED}' | tee .claude/login > .codex/login`,
        `echo '${TEAM.token}' > .gh-double/token`,
        "git config --global user.name Team",
        "git config --global user.email team@lab.invalid",
      ].join(" && "),
    );
  }

  /** Runs a shell command in the account's home, outside the server. */
  as = (command: string) => sh(command, this.accountHome);

  /** The folder a person's `claude` or `codex` keeps its sign-in in. */
  folderOf = (user: Person, provider: keyof typeof providers) =>
    NodePath.join(
      this.home,
      "userdata/accounts",
      this.memberOf(user),
      providers[provider].instanceId,
    );
  /** Signs someone in to both, as themselves, before their first device connects. */
  signIn(user: Person) {
    for (const provider of ["codex", "claude"] as const) {
      const folder = this.folderOf(user, provider);
      NodeFS.mkdirSync(folder, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(folder, "login"), user);
    }
  }

  memberOf(user: Person) {
    const member = this.members.get(user);
    if (member === undefined) throw new Error(`${user} is not here yet`);
    return member;
  }

  /** What the doubles did for a person, or for nobody in particular. */
  agentLog = (user: Person | null) => {
    const person = user === null ? undefined : this.memberOf(user);
    return (this.log("agent") as unknown as ReadonlyArray<AgentRecord>).filter(
      (entry) => entry.person === person,
    );
  };

  /** Command lines of the processes that say they are a person's. */
  processes(user: Person): ReadonlyArray<string> {
    const label = `T3_PERSON=${this.memberOf(user)}`;
    return NodeFS.readdirSync("/proc").flatMap((pid) => {
      try {
        const environment = NodeFS.readFileSync(`/proc/${pid}/environ`, "utf8");
        // Another lab on this machine has an owner with the same ID.
        return environment.split("\0").includes(label) && environment.includes(`${this.dir}/`)
          ? [`${pid} ${NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ")}`]
          : [];
      } catch {
        return [];
      }
    });
  }

  /** Starts a commons nobody has used, with its owner signed in, and pairs them. */
  async share() {
    this.members.set("alice", OWNER_MEMBER_ID);
    this.signIn("alice");
    await this.start("--commons", "--public-url", "none");
    const owner = await this.owner("A");
    await owner.run({ type: "name.set", name: "Alice" });
    return owner;
  }

  private env(): NodeJS.ProcessEnv {
    const { PATH, USER, LANG, SHELL, XDG_RUNTIME_DIR } = process.env;
    return {
      PATH: `${this.dir}/doubles:${PATH}`,
      HOME: this.accountHome,
      USER,
      LANG,
      SHELL,
      // Turns the server's own systemd scopes on where the login has them.
      XDG_RUNTIME_DIR,
      T3CODE_DEV_SEED: "0",
      // All of it, to nowhere, so that a commons has something to refuse.
      T3CODE_TELEMETRY_TIER: "full",
      T3CODE_TELEMETRY_HOST: "http://127.0.0.1:9",
      ANTHROPIC_API_KEY: this.members.size === 0 ? undefined : PLANTED,
      CODEX_API_KEY: this.members.size === 0 ? undefined : PLANTED,
      LAB_GITHUB_LOG: NodePath.join(this.dir, "github.ndjson"),
    };
  }

  async cli(args: ReadonlyArray<string>) {
    const { stdout } = await execFile(
      process.execPath,
      ["apps/server/src/bin.ts", ...args, "--base-dir", this.home],
      { cwd: this.repo, env: this.env() },
    );
    return stdout.trim();
  }

  /** Runs `t3 serve` with these flags until it ends, and answers what it printed. */
  async refusesToServe(...flags: ReadonlyArray<string>) {
    return execFile(
      process.execPath,
      ["apps/server/src/bin.ts", "serve", ...flags, "--base-dir", this.home],
      { cwd: REPO, env: this.env(), timeout: 60_000 * patience },
    ).then(
      () => undefined,
      (error: { readonly stdout: string; readonly stderr: string }) =>
        `${error.stdout}${error.stderr}`,
    );
  }

  async start(...flags: ReadonlyArray<string>) {
    const out = NodeFS.openSync(NodePath.join(this.dir, "server.log"), "a");
    this.server = NodeChildProcess.spawn(
      process.execPath,
      [
        "--import",
        NodePath.join(this.dir, "doubles/github.mjs"),
        "apps/server/src/bin.ts",
        "serve",
        "--host",
        this.host,
        "--port",
        String(this.port),
        "--base-dir",
        this.home,
        ...flags,
      ],
      { cwd: this.repo, env: this.env(), stdio: ["ignore", out, out] },
    );
    await until(
      "the server",
      async () => {
        if (this.server?.exitCode !== null)
          throw new Error(`Server exited; see ${this.dir}/server.log`);
        return fetch(`${this.origin}/.well-known/t3/environment`).then(
          (response) => response.ok,
          () => false,
        );
      },
      240,
    ).catch(async (error: unknown) => {
      await this.stop();
      throw error;
    });
  }

  async stop() {
    const server = this.server;
    if (server === undefined || server.exitCode !== null) return;
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await Promise.race([exited, sleep(20_000).then(() => server.kill("SIGKILL"))]);
    this.server = undefined;
  }

  /** The owner's own device, signed in the way the CLI signs one in. */
  async owner(label: string) {
    return Device.connect(
      this,
      label,
      await this.cli(["auth", "session", "issue", "--token-only", "--label", label]),
    );
  }

  descriptor = () =>
    fetch(`${this.origin}/.well-known/t3/environment`).then((response) =>
      response.json(),
    ) as Promise<{ readonly environmentId: EnvironmentId; readonly label: string }>;

  /** Exchanges a pairing credential for a session, as every client does. */
  async pair(credential: string) {
    const response = await fetch(`${this.origin}/oauth/token`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: credential,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      }),
    });
    if (!response.ok) return undefined;
    return ((await response.json()) as { access_token: string }).access_token;
  }
}

const make = RpcClient.make(WsRpcGroup);
type Client = Effect.Success<typeof make>;
class LabClient extends Context.Service<LabClient, Client>()(
  "@t3tools/scripts/multiplayer/lab/LabClient",
) {}

/** A signed-in client with one socket: a person's laptop, or their second one. */
export class Device {
  readonly label: string;
  readonly token: string;
  readonly lab: Lab;
  /** Set once the server ends the connection. */
  closed = false;
  private watcher?: WebSocket;
  private readonly runtime: ManagedRuntime.ManagedRuntime<LabClient, unknown>;
  private constructor(
    lab: Lab,
    label: string,
    token: string,
    runtime: ManagedRuntime.ManagedRuntime<LabClient, unknown>,
  ) {
    this.lab = lab;
    this.label = label;
    this.token = token;
    this.runtime = runtime;
  }

  static async ticket(lab: Lab, token: string) {
    const response = await fetch(`${lab.origin}/api/auth/websocket-ticket`, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) return undefined;
    return ((await response.json()) as { ticket: string }).ticket;
  }

  static async connect(lab: Lab, label: string, token: string) {
    const ticket = await Device.ticket(lab, token);
    if (ticket === undefined) throw new Error(`${label} is not signed in`);
    const url = `${lab.origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`;
    const runtime = ManagedRuntime.make(
      Layer.effect(LabClient, make).pipe(
        // A busy test machine can hold a pong back for longer than the default five seconds.
        Layer.provide(RpcClient.layerProtocolSocket({ pingTimeout: "60 seconds" })),
        Layer.provide(Socket.layerWebSocket(url)),
        Layer.provide(RpcSerialization.layerJson),
        Layer.provide(NodeWS.layerWebSocketConstructor),
      ),
    );
    const device = new Device(lab, label, token, runtime);
    const watcher = new WebSocket(
      url.replace(
        encodeURIComponent(ticket),
        encodeURIComponent((await Device.ticket(lab, token))!),
      ),
    );
    device.watcher = watcher;
    watcher.addEventListener("close", () => (device.closed = true));
    return device;
  }

  call = <A, E>(use: (client: Client) => Effect.Effect<A, E>): Promise<A> =>
    this.runtime.runPromise(
      LabClient.use((client) => use(client).pipe(Effect.timeout(90_000 * patience))),
    );

  dispatch = (command: Parameters<Client["orchestration.dispatchCommand"]>[0]) =>
    this.call((client) => client["orchestration.dispatchCommand"](command));

  /** Collects a subscription until the device disconnects. */
  watch<A, E>(use: (client: Client) => Stream.Stream<A, E>): ReadonlyArray<A> {
    const items: A[] = [];
    this.runtime.runFork(
      LabClient.use((client) =>
        Stream.runForEach(use(client), (item) => Effect.sync(() => items.push(item))),
      ).pipe(Effect.ignore),
    );
    return items;
  }

  disconnect = () => {
    this.watcher?.close();
    return this.runtime.dispose();
  };

  run = (action: MultiplayerAction): Promise<MultiplayerActionResult> =>
    this.call((client) => client["multiplayer.run"](action));

  async newThread(
    projectId: ProjectId,
    title: string,
    runtimeMode: RuntimeMode = "full-access",
    provider: keyof typeof providers = "claude",
  ) {
    const threadId = ThreadId.make(NodeCrypto.randomUUID());
    await this.call((client) =>
      client["orchestration.dispatchCommand"]({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        threadId,
        projectId,
        title,
        modelSelection: providers[provider],
        runtimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      }),
    );
    return threadId;
  }

  /** Sends as the composer does; the server decides whose thread it lands in. */
  send = (threadId: ThreadId, text: string) =>
    this.call((client) =>
      client["orchestration.dispatchCommand"]({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        messageId: MessageId.make(NodeCrypto.randomUUID()),
        threadId,
        text,
        attachments: [],
        deliveryIntent: "auto",
        dispatchMode: { type: "start_immediately" },
      }),
    );

  projection = (threadId: ThreadId) =>
    this.call((client) => client["orchestration.getThreadProjection"]({ threadId }));

  /** Sends a message and returns the answer to it, whatever other turns the thread has meanwhile. */
  async answer(threadId: ThreadId, text: string) {
    await this.send(threadId, text);
    const { projection, run } = await until(`${this.label}'s answer`, async () => {
      const projection = await this.projection(threadId);
      const message = projection.messages.findLast(
        (entry) => entry.role === "user" && entry.text === text,
      );
      const run = projection.runs.find((entry) => entry.userMessageId === message?.id);
      return run !== undefined && run.completedAt !== null && { projection, run };
    });
    return (
      projection.messages.findLast(
        (message) => message.role === "assistant" && message.runId === run.id,
      )?.text ?? ""
    );
  }

  /** Waits until every run of the thread has ended, and returns its last answer. */
  async settled(threadId: ThreadId, runs = 1) {
    const projection = await until(`${this.label}'s turn`, async () => {
      const current = await this.projection(threadId);
      return (
        current.runs.length >= runs &&
        current.runs.every((run) => run.completedAt !== null) &&
        current
      );
    });
    return projection.messages.findLast((message) => message.role === "assistant")?.text ?? "";
  }

  /** Types a command into a new terminal, and reads what it shows until the command is over. */
  async shell(threadId: ThreadId, cwd: string, command: string) {
    const terminal = { threadId, terminalId: `lab-${NodeCrypto.randomUUID().slice(0, 8)}` };
    const events = this.watch((client) =>
      client["terminal.attach"]({ ...terminal, cwd, cols: 200, rows: 40 }),
    );
    await until("a terminal", () => events.length > 0);
    await this.call((client) =>
      client["terminal.write"]({ ...terminal, data: `${command}; echo do''ne\r` }),
    );
    const text = () =>
      events
        .map((event) =>
          event.type === "output"
            ? event.data
            : event.type === "snapshot"
              ? event.snapshot.history
              : "",
        )
        .join("");
    await until("the shell", () => text().includes("done"));
    return { terminal, text: text() };
  }

  async setUp(project: string): Promise<ProjectId> {
    const id = ProjectId.make(NodeCrypto.randomUUID());
    await this.call((client) =>
      client["projects.mutate"]({
        type: "project.create",
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        projectId: id,
        title: "sample",
        workspaceRoot: project,
        scripts: [
          {
            id: "web",
            name: "Web",
            command: "node server.cjs",
            icon: "play",
            runOnWorktreeCreate: false,
          },
        ],
        defaultModelSelection: providers.claude,
      }),
    );
    return id;
  }
}
