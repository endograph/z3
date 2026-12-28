// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- A lab script drives real processes and sockets.
/**
 * A disposable shared environment on one Linux machine: its own repository, remote, database and
 * mocked provider, GitHub CLI, GitHub API and ssh. The server, everyone's folders, sockets, Git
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
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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

/** The agent double, and the doubles behind T3 Code's own Codex and Claude adapters. */
export const providers = {
  agent: { instanceId: ProviderInstanceId.make("agentDouble"), model: "double" },
  codex: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
  claude: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-6" },
};
const AGENT = providers.agent.instanceId;

/** Turned off, so nothing here reaches one that happens to be installed. */
const REAL_PROVIDERS = ["cursor", "githubCopilot", "muse", "pi", "opencode", "antigravity"];

export const people = [
  { user: "alice", name: "Alice Lab", email: "alice@lab.invalid" },
  { user: "bob", name: "Bob Lab", email: "bob@lab.invalid" },
  { user: "carol", name: "Carol Lab", email: "carol@lab.invalid" },
] as const;
export type Person = (typeof people)[number]["user"];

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

/** Where each person's folder is, once they are in. A name stands for one folder at a time. */
const folders = new Map<Person, { readonly memberId: MemberId; readonly home: string }>();
export function folderOf(user: Person) {
  const folder = folders.get(user);
  if (folder === undefined) throw new Error(`${user} has no folder yet`);
  return folder;
}

/** Everyone who has moved in so far. */
export const housed = () => [...folders.keys()];

/** Runs a shell command in a person's folder, outside the server. */
export const as = (user: Person, command: string) => sh(command, folderOf(user).home);

/** Command lines of the processes that say they are a person's. */
export function processes(user: Person): ReadonlyArray<string> {
  const { memberId, home } = folderOf(user);
  return NodeFS.readdirSync("/proc").flatMap((pid) => {
    try {
      const environment = NodeFS.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
      return environment.includes(`T3_PERSON=${memberId}`) && environment.includes(`HOME=${home}`)
        ? [`${pid} ${NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ")}`]
        : [];
    } catch {
      return [];
    }
  });
}

const readLog = <A>(text: string): ReadonlyArray<A> =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as A);

export interface AgentRecord {
  readonly event: "launch" | "prompt" | "instructions" | "tools" | "sign-in" | "sign-out" | "exit";
  readonly provider: string;
  readonly user: Person;
  readonly person?: string;
  readonly thread?: string;
  readonly home: string;
  readonly login: string | null;
  readonly secrets: ReadonlyArray<string>;
  readonly session: string;
  readonly text: string;
  readonly pid: number;
  readonly cwd: string;
}
/** What a person's agent double wrote into that person's folder. */
export const agentLog = async (user: Person) =>
  readLog<AgentRecord>(await as(user, "cat ~/.agent-double/log.ndjson 2>/dev/null || true"));
export const ghLog = async (user: Person) =>
  readLog<{ readonly user: Person; readonly args: ReadonlyArray<string>; readonly token: string }>(
    await as(user, "cat ~/.gh-double/log.ndjson 2>/dev/null || true"),
  );

export class Lab {
  readonly dir: string;
  readonly port: number;
  readonly host: string;
  server: NodeChildProcess.ChildProcess | undefined;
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
  /** Stands in for the home of the server's Linux account. */
  get accountHome() {
    return NodePath.join(this.dir, "account");
  }
  log = (name: "ssh" | "github") => {
    const file = NodePath.join(this.dir, `${name}.ndjson`);
    return NodeFS.existsSync(file)
      ? readLog<Record<string, unknown>>(NodeFS.readFileSync(file, "utf8"))
      : [];
  };

  /** Starts over: a fresh directory, repository and remote, and an account with logins of its own. */
  async prepare() {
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
        `printf '%s\\n' 'const http = require("node:http");' 'http.createServer((_, answer) => answer.end("hello")).listen(${this.port + 1}, "127.0.0.1", () => console.log("Listening as " + require("node:path").basename(process.env.HOME)));' > server.cjs`,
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
    await this.furnish(this.accountHome, {
      user: "server",
      name: "Server",
      email: "server@lab.invalid",
    });
  }

  private furnish = (home: string, person: { user: string; name: string; email: string }) =>
    sh(
      [
        "mkdir -p .agent-double .gh-double",
        `echo '${person.user}' > .who`,
        `echo '${person.user}-login' > .agent-double/login`,
        `echo 'token-of-${person.user}' > .gh-double/token`,
        `git config --global user.name '${person.name}'`,
        `git config --global user.email '${person.email}'`,
      ].join(" && "),
      home,
    );

  /** Leaves the server's account without logins and with a home it cannot write, as sharing needs. */
  async emptyAccount() {
    await sh("chmod 700 . && find . -mindepth 1 -delete && chmod 500 .", this.accountHome);
  }

  /** Waits for the folder the server makes for someone, and gives them logins there. */
  async moveIn(user: Person, memberId: MemberId) {
    const home = NodePath.join(this.home, "people", memberId);
    await until(`${user}'s folder`, () => NodeFS.existsSync(NodePath.join(home, ".gnupg")));
    folders.set(user, { memberId, home });
    await this.furnish(
      home,
      people.find((person) => person.user === user)!,
    );
  }

  async share(owner: Device) {
    await this.emptyAccount();
    await owner.run({ type: "share", name: "Alice" });
    await this.moveIn("alice", OWNER_MEMBER_ID);
    await sh("echo services > .who", NodePath.join(this.home, "people/services"));
  }

  /** What ran for nobody in particular: in the account's own home, or in the one for services. */
  async serverLog() {
    const logs = [this.accountHome, NodePath.join(this.home, "people/services")].map((home) =>
      NodePath.join(home, ".agent-double/log.ndjson"),
    );
    return logs.flatMap((log) =>
      NodeFS.existsSync(log) ? readLog<AgentRecord>(NodeFS.readFileSync(log, "utf8")) : [],
    );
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
      AGENT_DOUBLE_TOKEN: "server-environment-secret",
      LAB_GITHUB_LOG: NodePath.join(this.dir, "github.ndjson"),
    };
  }

  async cli(args: ReadonlyArray<string>) {
    const { stdout } = await execFile(
      process.execPath,
      ["apps/server/src/bin.ts", ...args, "--base-dir", this.home],
      { cwd: REPO, env: this.env() },
    );
    return stdout.trim();
  }

  async start() {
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
      ],
      { cwd: REPO, env: this.env(), stdio: ["ignore", out, out] },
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

  /** Reads or opens an invitation as a new browser would. */
  join = (
    body: { readonly invitation: string } | { readonly token: string } | { readonly claim: string },
  ) =>
    fetch(`${this.origin}/api/multiplayer/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("token" in body ? { ...body, device: "Lab device" } : body),
    }).then((response) => response.json()) as Promise<{
      readonly status: "invited" | "ready" | "waiting" | "refused";
      readonly credential?: string;
      readonly claim?: string;
      readonly code?: string;
      readonly message?: string;
      readonly environment?: string;
      readonly environmentId?: string;
      readonly owner?: string;
      readonly instructions?: string;
      readonly requiresApproval?: boolean;
    }>;

  descriptor = () =>
    fetch(`${this.origin}/.well-known/t3/environment`).then((response) =>
      response.json(),
    ) as Promise<{ readonly environmentId: EnvironmentId; readonly label: string }>;

  /** Exchanges a pairing credential for a session, as every client does. */
  async pair(credential: string) {
    const response = await fetch(`${this.origin}/oauth/token`, {
      method: "POST",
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

  disconnect = () => this.runtime.dispose();

  run = (action: MultiplayerAction): Promise<MultiplayerActionResult> =>
    this.call((client) => client["multiplayer.run"](action));

  async newThread(
    projectId: ProjectId,
    title: string,
    runtimeMode: RuntimeMode = "full-access",
    provider: keyof typeof providers = "agent",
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
    await this.call((client) =>
      client["server.updateSettings"]({
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: AGENT,
          instance: {
            displayName: "Agent double (mock)",
            driver: ProviderDriverKind.make("acpRegistry"),
            enabled: true,
            config: {
              source: "local",
              commandPath: process.execPath,
              commandArgs: [NodePath.join(this.lab.dir, "doubles/agent.mjs")],
            },
          },
        },
      }),
    );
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
        defaultModelSelection: { instanceId: AGENT, model: "double" },
      }),
    );
    return id;
  }
}
