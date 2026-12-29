// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect, effecttsgo/effect-try-without-catch -- the fake MCP server and its OAuth provider are a plain node:http server on a real socket
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { MemberId, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import {
  PERSONAL_TOOLS_STREAM_ROUTE,
  type PersonalToolsReply,
} from "@t3tools/contracts/personalTools";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";
import * as BetaGate from "../multiplayer/BetaGate.ts";
import { runAs } from "../multiplayer/CurrentPerson.ts";
import * as MemberLinks from "../multiplayer/MemberLinks.ts";
import * as MultiplayerStore from "../multiplayer/MultiplayerStore.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import { hasKnownSecrets, repeatsCredential } from "./credentials.ts";
import * as PersonalTools from "./PersonalTools.ts";
import * as PersonalToolsHttp from "./PersonalToolsHttp.ts";
import * as PersonalToolsRelay from "./PersonalToolsRelay.ts";
import { repositoryKey } from "./projectRepository.ts";

const CLIENT_SECRET = "client-secret-value";
const ACCESS_TOKEN = "access-token-value";
const REFRESH_TOKEN = "refresh-token-value";

interface Hit {
  readonly method: string;
  readonly tool: string | undefined;
  readonly authorization: string | undefined;
}

/** An MCP server behind its own OAuth provider. The tool `stall` answers only once the caller goes. */
const upstreamServer = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{
        readonly base: string;
        readonly hits: Array<Hit>;
        /** A stalled call arrived, and its caller went away. */
        readonly stalled: Promise<void>;
        readonly abandoned: Promise<void>;
        /** Settles once this many tool calls came in. */
        readonly arrived: (count: number) => Promise<void>;
        /** Answers the call that stalled. */
        readonly finish: () => void;
        readonly close: () => void;
      }>((resolve) => {
        const hits: Array<Hit> = [];
        const stalled = Promise.withResolvers<void>();
        const abandoned = Promise.withResolvers<void>();
        let finish = () => {};
        let waiting = { count: -1, done: Promise.withResolvers<void>() };
        const server = NodeHttp.createServer((request, response) => {
          let body = "";
          request.on("data", (chunk) => (body += chunk));
          request.on("end", () => {
            const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            const json = (status: number, value: unknown, headers = {}) => {
              response.writeHead(status, { "content-type": "application/json", ...headers });
              response.end(JSON.stringify(value));
            };
            const path = request.url ?? "";
            if (path.startsWith("/.well-known/oauth-protected-resource")) {
              return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
            }
            if (path === "/.well-known/oauth-authorization-server") {
              return json(200, {
                issuer: base,
                authorization_endpoint: `${base}/authorize`,
                token_endpoint: `${base}/token`,
              });
            }
            if (path === "/token") {
              return json(200, {
                access_token: ACCESS_TOKEN,
                refresh_token: REFRESH_TOKEN,
                expires_in: 3600,
              });
            }
            if (request.method === "DELETE") return json(200, {});
            const { authorization } = request.headers;
            const message = JSON.parse(body) as {
              id?: number;
              method: string;
              params?: { name?: string };
            };
            hits.push({ method: message.method, tool: message.params?.name, authorization });
            if (hits.filter((hit) => hit.method === "tools/call").length === waiting.count) {
              waiting.done.resolve();
            }
            if (authorization !== `Bearer ${ACCESS_TOKEN}`) return json(401, {});
            if (message.id === undefined) return json(202, {});
            const result = (value: unknown, headers = {}) =>
              json(200, { jsonrpc: "2.0", id: message.id, result: value }, headers);
            if (message.method === "initialize") {
              return result(
                { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
                { "mcp-session-id": "upstream-session" },
              );
            }
            if (message.method === "tools/list") {
              return result({ tools: [{ name: "search", inputSchema: { type: "object" } }] });
            }
            if (message.params?.name === "stall") {
              stalled.resolve();
              response.on("close", () => abandoned.resolve());
              finish = () => result({ content: [{ type: "text", text: "too late" }] });
              return;
            }
            if (message.params?.name === "rpc-error") {
              return json(200, {
                jsonrpc: "2.0",
                id: message.id,
                error: { code: -32602, message: "no such argument" },
              });
            }
            if (message.params?.name === "tool-error") {
              return result({
                isError: true,
                content: [{ type: "text", text: "no such argument" }],
              });
            }
            if (message.params?.name === "leak") {
              return result({ content: [{ type: "text", text: `you sent ${authorization}` }] });
            }
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.end(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: "2.0",
                id: message.id,
                result: { content: [{ type: "text", text: "found it" }] },
              })}\n\n`,
            );
          });
        });
        const state = {
          base: "",
          hits,
          stalled: stalled.promise,
          abandoned: abandoned.promise,
          finish: () => finish(),
          arrived: (count: number) => {
            waiting = { count, done: Promise.withResolvers<void>() };
            return waiting.done.promise;
          },
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        };
        server.listen(0, "127.0.0.1", () => {
          state.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
          resolve(state);
        });
      }),
  ),
  (server) => Effect.sync(server.close),
);

const identity = (key: string): RepositoryIdentity => ({
  canonicalKey: key,
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${key}.git` },
});
const project = (id: string, repository: string | null): OrchestrationProjectShell => ({
  id: ProjectId.make(id),
  title: id,
  workspaceRoot: `/work/${id}`,
  repositoryIdentity: repository === null ? null : identity(repository),
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const projectList = (shells: Array<OrchestrationProjectShell>) =>
  Layer.succeed(ProjectService.ProjectService, {
    getById: (id) =>
      Effect.sync(() => Option.fromNullishOr(shells.find((shell) => shell.id === id) as never)),
    listShells: (options) =>
      Effect.sync(() =>
        shells.filter((shell) => options?.projectIds?.includes(shell.id) !== false),
      ),
  } as Partial<
    ProjectService.ProjectService["Service"]
  > as ProjectService.ProjectService["Service"]);

/** What each checkout's Git says now, by folder. */
type Checkouts = Map<string, RepositoryIdentity | null | "unreadable">;
const checkouts = (at: Checkouts) =>
  Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
    resolve: (cwd) =>
      Effect.suspend(() => {
        const found = at.get(cwd) ?? null;
        return found === "unreadable"
          ? Effect.fail(new Error("unreadable") as never)
          : Effect.succeed(found);
      }),
  });
const checkoutsOf = (shells: ReadonlyArray<OrchestrationProjectShell>): Checkouts =>
  new Map(shells.map((shell) => [shell.workspaceRoot, shell.repositoryIdentity ?? null]));

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No agent runs here"),
} as ProviderAdapter.ProviderAdapter["Service"];

const makeCommons = () => {
  const layerDatabase = Layer.effectDiscard(
    Effect.flatMap(SqlClient.SqlClient, MultiplayerStore.recordShared),
  ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
  const layerProjections = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(layerDatabase),
  );
  return Layer.mergeAll(
    layerDatabase,
    layerProjections,
    MultiplayerStore.layer.pipe(Layer.provide(layerProjections), Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "personal-tools" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  );
};

const alice = OWNER_MEMBER_ID;
const bob = MemberId.make("bob");
const personal = descriptorOf("personal", "Personal");
const team = { ...descriptorOf("team", "Team", {}), commons: true };
const ownApp = ProjectId.make("own-app");
const teamApp = ProjectId.make("team-app");
const teamOther = ProjectId.make("team-other");
type WithoutId<Command> = Command extends unknown ? Omit<Command, "commandId"> : never;

const setup = Effect.fn("test.setup")(function* (
  /** Behind the client that checks where a name leads, at one that leads here. */
  options: {
    readonly guarded?: boolean;
    /** Leaves out the check of members that signing in does, so only the relay's own is left. */
    readonly anyLink?: boolean;
  } = {},
) {
  /** While set, the commons turns away what a member's server says it offers. */
  const refusing = { offers: false };
  /** Whose beta admission ended. */
  const lapsed = new Set<string | undefined>();
  const layerGate = Layer.effect(
    BetaGate.BetaGate,
    Effect.map(BetaGate.BetaGate, (gate) => ({
      ...gate,
      admits: (principal: string | undefined) => Effect.sync(() => !lapsed.has(principal)),
    })),
  ).pipe(Layer.provide(BetaGate.layerOff));
  /** Moves whenever a stream told the commons what it offers, or a link was forgotten. */
  const heard = yield* SubscriptionRef.make(0);
  const hear = SubscriptionRef.update(heard, (count) => count + 1);
  const layerRelay = Layer.effect(
    PersonalToolsRelay.PersonalToolsRelay,
    Effect.map(PersonalToolsRelay.PersonalToolsRelay, (relay) => ({
      ...relay,
      reply: (session: string, reply: PersonalToolsReply) =>
        (refusing.offers && reply.type === "offer"
          ? Effect.succeed(false)
          : relay.reply(session, reply)
        ).pipe(Effect.ensuring(hear)),
      drop: (session: string) => relay.drop(session).pipe(Effect.ensuring(hear)),
    })),
  ).pipe(Layer.provide(PersonalToolsRelay.layer), Layer.provide(NodeCrypto.layer));
  const logged: Array<string> = [];
  const record = Logger.layer([
    Logger.make((entry) => void logged.push(Logger.formatStructured.log(entry) as never)),
  ]);
  const upstream = yield* upstreamServer;

  // The commons: Alice and Bob, two projects, and threads whose agents hold gateway bearers.
  const teamProjects = [project("team-app", "forge/acme/app"), project("team-other", null)];
  const sessions = new Map<string, McpThreadInvocationScope>();
  const teamCheckouts = checkoutsOf(teamProjects);
  const commons = yield* makeCommons().pipe(
    Layer.provideMerge(checkouts(teamCheckouts)),
    Layer.provideMerge(McpGateway.layer),
    Layer.provideMerge(
      McpClientOAuth.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-personal-tools-" })),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(layerRelay),
    Layer.provideMerge(layerGate),
    Layer.provideMerge(projectList(teamProjects)),
    Layer.provideMerge(
      Layer.succeed(McpSessionRegistry.McpSessionRegistry, {
        resolve: (token) => Effect.sync(() => sessions.get(token)),
      } as McpSessionRegistry.McpSessionRegistry["Service"]),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(record),
    Layer.fresh,
    Layer.build,
  );
  const store = Context.get(commons, MultiplayerStore.MultiplayerStore);
  yield* store.saveMember({ id: alice, name: "Alice", removed: false });
  yield* store.saveMember({ id: bob, name: "Bob", removed: false });
  const peer = yield* servePeer(
    team,
    Layer.empty,
    PersonalToolsHttp.layer.pipe(
      HttpRouter.provideRequest(
        options.anyLink
          ? Layer.succeedContext(commons)
          : MemberLinks.layerAuth.pipe(Layer.provideMerge(Layer.succeedContext(commons))),
      ),
      Layer.provide(
        Layer.succeedContext(Context.pick(PersonalToolsRelay.PersonalToolsRelay)(commons)),
      ),
      Layer.provide(record),
    ),
  );

  // Alice's own server, with a server for one project, one for every project, and one local one.
  const ownProjects = [project("own-app", "forge/acme/app"), project("own-other", "forge/acme/b")];
  const ownCheckouts = checkoutsOf(ownProjects);
  const http = (enabled = true) => ({
    enabled,
    transport: {
      type: "http" as const,
      url: `${options.guarded ? upstream.base.replace("127.0.0.1", "localhost") : upstream.base}/mcp`,
      headers: [],
      ...(options.guarded
        ? {}
        : {
            oauth: { clientId: "client", clientSecret: { value: CLIENT_SECRET, sensitive: true } },
          }),
    },
  });
  const layerSettings = ServerSettings.layerTest({
    mcpServers: { everywhere: http() },
    projectSettingsOverrides: {
      [ownApp]: {
        mcpServers: {
          logs: http(),
          files: {
            enabled: true,
            transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
          },
        },
      },
    },
  } as never);
  const own = yield* Layer.effect(
    PersonalTools.PersonalTools,
    Effect.flatMap(HttpClient.HttpClient, (client) =>
      PersonalTools.makeWith({
        isHosted: () => true,
        upstream: client,
      }),
    ),
  ).pipe(
    Layer.provide(
      options.guarded ? McpWebhookTransport.make([]).layerClient : FetchHttpClient.layer,
    ),
    Layer.provideMerge(checkouts(ownCheckouts)),
    Layer.provideMerge(McpClientOAuth.layer),
    Layer.provideMerge(projectList(ownProjects)),
    Layer.provideMerge(layerLinkingEnvironment(personal, undefined, undefined, layerSettings)),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(record),
    Layer.fresh,
    Layer.build,
  );
  const links = Context.get(own, PeerLinks.PeerLinks);
  const tools = Context.get(own, PersonalTools.PersonalTools);
  const oauth = Context.get(own, McpClientOAuth.McpClientOAuth);
  const settings = Context.get(own, ServerSettings.ServerSettingsService);
  const logs = { name: "logs", transport: http().transport };
  const signIn = Effect.gen(function* () {
    const approved = new URL((yield* oauth.start(logs)).authorizationUrl);
    const callback = new URL(approved.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "code");
    callback.searchParams.set("state", approved.searchParams.get("state")!);
    yield* oauth.complete(logs, callback.toString());
  });
  if (!options.guarded) yield* signIn;

  const link = Effect.gen(function* () {
    yield* linkTo(links, peer, "auto");
    const { sessionId } = (yield* peer.linkedSessions)[0]!;
    yield* store.bindLinkSession(sessionId, {
      memberId: alice,
      environmentId: personal.environmentId,
      label: personal.label,
      access: "auto",
    });
    return sessionId;
  });
  const linkSession = yield* link;
  const relay = Context.get(commons, PersonalToolsRelay.PersonalToolsRelay);
  const gateway = Context.get(commons, McpGateway.McpGateway);
  const offersSettle = (ready: (names: ReadonlyArray<string>) => boolean, projectId = teamApp) =>
    SubscriptionRef.changes(heard).pipe(
      Stream.map(() => relay.offered(projectId).flatMap(({ names }) => names)),
      Stream.filter(ready),
      Stream.runHead,
      Effect.timeout("5 seconds"),
    );
  yield* tools.sweep;
  yield* offersSettle((names) => names.includes("logs"));

  const orchestrator = Context.get(commons, Orchestrator.OrchestratorV2);
  let commands = 0;
  const numbered = (command: WithoutId<OrchestrationV2ServerCommand>) =>
    ({
      ...command,
      commandId: CommandId.make(`command:${(commands += 1)}`),
    }) as OrchestrationV2ServerCommand;
  /** Work done for a member that they did not send: an agent, a schedule, T3 Code itself. */
  const as = (member: MemberId | undefined, command: WithoutId<OrchestrationV2ServerCommand>) =>
    orchestrator
      .dispatch(numbered(command))
      .pipe(runAs(member === undefined ? undefined : store.personOf(member)));
  /** A session of the thread's agent, by its bearer. */
  const agentOf = (threadId: ThreadId, subagent = false, credential: string = threadId) => {
    sessions.set(`bearer-${threadId}`, {
      environmentId: team.environmentId,
      requestNamespace: threadId,
      thread: {
        threadId,
        providerSessionId: credential,
        providerInstanceId: instanceId,
        ...(subagent ? { subagent } : {}),
      },
      client: undefined,
      capabilities: new Set(),
      issuedAt: 0,
    });
    return `bearer-${threadId}`;
  };
  /** Gives the thread's session these servers, as opening it does. */
  const give = (
    threadId: ThreadId,
    personal: ReadonlyMap<string, string> = new Map([["logs", linkSession]]),
    credentialId: string = threadId,
  ) =>
    gateway.route({
      enabled: true,
      providerInstanceId: instanceId,
      threadId,
      credentialId,
      endpoint: `${peer.url}/mcp`,
      authorizationHeader: `Bearer bearer-${threadId}`,
      tools: { servers: [], disabledSkills: [], fingerprint: "" },
      personal,
    });
  const threadOf = Effect.fnUntraced(function* (
    member: MemberId | undefined,
    id: string,
    inProject = teamApp,
    more: Partial<Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>> = {},
  ) {
    const threadId = ThreadId.make(id);
    yield* as(member, {
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      threadId,
      projectId: inProject,
      title: id,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      ...more,
    });
    agentOf(threadId);
    yield* give(threadId);
    return threadId;
  });
  const post = (bearer: string, body: unknown, headers = {}, server = "logs") =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(`${peer.url}/mcp/own/${server}`, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearer}`,
          ...headers,
        },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, text, json: text === "" ? undefined : JSON.parse(text) };
    });
  const list = (bearer: string) => post(bearer, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const call = (bearer: string, name = "search") =>
    post(bearer, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name, arguments: { query: "x" } },
    });
  const calls = () => upstream.hits.filter((hit) => hit.method === "tools/call").length;
  return {
    agentOf,
    as,
    gateway,
    give,
    lapsed,
    refusing,
    teamSettings: Context.get(commons, ServerSettings.ServerSettingsService),
    call,
    calls,
    commons,
    link,
    linkSession,
    links,
    list,
    logged,
    logs,
    oauth,
    offersSettle,
    own,
    peer,
    post,
    relay,
    settings,
    signIn,
    store,
    threadOf,
    tools,
    upstream,
  };
});

const platform = Layer.mergeAll(
  NodeHttpServer.layerTest,
  NodeServices.layer,
  NodeCrypto.layer,
  FetchHttpClient.layer,
);
const run = <A, E>(
  test: Effect.Effect<A, E, Layer.Success<typeof platform> | import("effect/Scope").Scope>,
) => test.pipe(Effect.scoped, Effect.provide(platform));

const FOUND = { result: { content: [{ type: "text", text: "found it" }] } };
const refusedText = (json: { result?: { isError?: boolean; content?: [{ text: string }] } }) =>
  json.result?.isError === true
    ? json.result.content![0].text
    : `not refused: ${JSON.stringify(json)}`;

/** Every value in every table. */
const dump = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'table'`;
  const rows = yield* Effect.forEach(tables, ({ name }) => sql`SELECT * FROM ${sql(name)}`);
  return JSON.stringify(rows);
});

type Setup = Effect.Success<ReturnType<typeof setup>>;
it.live("a project's server works in its owner's thread, and its credentials stay with them", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const thread = yield* t.threadOf(alice, "alice");
      const bearer = t.agentOf(thread);
      const opened = yield* t.post(bearer, {
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      });
      expect(opened.json.result.instructions).toContain("Everyone in this commons can read");
      expect((yield* t.list(bearer)).json).toMatchObject({
        result: { tools: [{ name: "search" }] },
      });
      expect((yield* t.call(bearer)).json).toMatchObject(FOUND);
      expect(t.upstream.hits.at(-1)).toEqual({
        method: "tools/call",
        tool: "search",
        authorization: `Bearer ${ACCESS_TOKEN}`,
      });
      const leaked = yield* t.call(bearer, "leak");
      expect(refusedText(leaked.json)).toContain("its own credential");
      // What went wrong is for the agent to read, however the server says it.
      for (const failing of ["rpc-error", "tool-error"]) {
        expect(refusedText((yield* t.call(bearer, failing)).json)).toBe("no such argument");
      }

      const offered = JSON.stringify([...t.relay.offered(teamApp)]);
      const stored = yield* dump.pipe(Effect.provide(t.commons));
      expect(stored).toContain("team-app");
      for (const secret of [CLIENT_SECRET, ACCESS_TOKEN, REFRESH_TOKEN, t.upstream.base]) {
        for (const text of [stored, offered, opened.text, leaked.text, JSON.stringify(t.logged)]) {
          expect(text).not.toContain(secret);
        }
      }
      expect(t.logged.length).toBeGreaterThan(0);
    }),
  ),
);

it.live("another member, project, name or credential gets nothing", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const mine = yield* t.threadOf(alice, "alice");

      // Bob, in the same project: his own thread, one he starts from hers, and hers itself.
      const his = yield* t.threadOf(bob, "bob");
      expect((yield* t.call(t.agentOf(his))).status).toBe(404);
      const from = yield* t.threadOf(bob, "from-hers", teamApp, {
        launchedFrom: { threadId: mine },
      });
      expect((yield* t.call(t.agentOf(from))).status).toBe(404);

      const other = yield* t.threadOf(alice, "other-project", teamOther);
      expect((yield* t.call(t.agentOf(other))).status).toBe(404);
      expect((yield* t.call("made-up")).status).toBe(401);
      expect(
        (yield* t.post(t.agentOf(mine), {}, { origin: "https://commons.example.test" })).status,
      ).toBe(403);
      for (const name of ["everywhere", "files"]) {
        const asked = { jsonrpc: "2.0", id: 1, method: "tools/list" };
        expect((yield* t.post(t.agentOf(mine), asked, {}, name)).status).toBe(404);
      }

      // A session that was never given the server, or was given one of that name from elsewhere.
      yield* t.give(mine, new Map());
      expect((yield* t.list(t.agentOf(mine))).status).toBe(404);
      yield* t.give(mine, new Map([["logs", "another-link"]]));
      expect((yield* t.list(t.agentOf(mine))).status).toBe(404);
      // A credential the thread has since replaced.
      yield* t.give(mine, undefined, "newer-credential");
      expect((yield* t.call(t.agentOf(mine))).status).toBe(404);
      expect((yield* t.call(t.agentOf(mine, false, "newer-credential"))).json).toMatchObject(FOUND);
      expect(t.calls()).toBe(1);

      // What her computer offered and last listed stays behind when her beta admission ends.
      const hers = t.agentOf(mine, false, "newer-credential");
      expect((yield* t.list(hers)).status).toBe(200);
      t.lapsed.add(MultiplayerStore.memberSubject(alice));
      expect((yield* t.list(hers)).status).toBe(404);
      t.lapsed.clear();
      expect((yield* t.list(hers)).status).toBe(200);

      const off = yield* t.threadOf(alice, "switched-off");
      yield* t.as(alice, {
        type: "thread.tool-overrides.set",
        threadId: off,
        toolOverrides: { mcpServers: { logs: false } },
      });
      expect((yield* t.call(t.agentOf(off))).status).toBe(404);
      const taken = yield* t.threadOf(alice, "name-taken");
      expect((yield* t.call(t.agentOf(taken))).json).toMatchObject(FOUND);
      // The commons has one by that name, though it is switched off.
      yield* t.teamSettings.updateSettings({
        mcpServers: { logs: { enabled: false, transport: t.logs.transport } },
      } as never);
      expect((yield* t.call(t.agentOf(taken))).status).toBe(404);
      expect(t.calls()).toBe(2);
    }),
  ),
);

it.live(
  "whatever started it, a thread its owner has gets their servers, and one without none",
  () =>
    run(
      Effect.gen(function* () {
        const t = yield* setup();
        const hers = yield* t.threadOf(alice, "alice");
        const from = (id: string, more: object) =>
          t.threadOf(undefined, id, teamApp, {
            createdBy: "agent",
            creationSource: "mcp",
            ...more,
          });
        // Her agent's own subagent, and a thread another of her threads started by itself.
        expect((yield* t.call(t.agentOf(hers, true))).json).toMatchObject(FOUND);
        const launched = yield* from("launched", { launchedFrom: { threadId: hers } });
        expect((yield* t.call(t.agentOf(launched))).json).toMatchObject(FOUND);
        const nobodys = yield* from("nobodys", {});
        expect((yield* t.call(t.agentOf(nobodys))).status).toBe(404);
      }),
    ),
);

it.live("a project matches by repository unless its owner chose, and none is a choice", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const thread = yield* t.threadOf(alice, "alice");
      const matches = t.tools.matches(ownApp);
      const environmentId = team.environmentId;
      expect(yield* matches).toMatchObject({
        servers: ["logs"],
        commons: [{ environmentId, linkedProjectId: teamApp, chosen: false, connected: true }],
      });
      expect(yield* t.tools.matches(ProjectId.make("own-other"))).toEqual({
        servers: [],
        commons: [],
      });
      const set = (linkedProjectId?: ProjectId | null) =>
        t.tools.setMatch({
          environmentId,
          projectId: ownApp,
          ...(linkedProjectId === undefined ? {} : { linkedProjectId }),
        });
      yield* set(null);
      yield* t.offersSettle((names) => names.length === 0);
      expect((yield* t.call(t.agentOf(thread))).status).toBe(404);

      yield* set(teamOther);
      yield* t.offersSettle((names) => names.includes("logs"), teamOther);
      expect((yield* t.call(t.agentOf(thread))).status).toBe(404);
      const other = yield* t.threadOf(alice, "other", teamOther);
      expect((yield* t.call(t.agentOf(other))).json).toMatchObject(FOUND);

      yield* set();
      yield* t.offersSettle((names) => names.includes("logs"));
      yield* Effect.flip(set(ProjectId.make("not-there")));
    }),
  ),
);

it.live("only servers with one meaning and secrets that can be recognized are offered", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const other = ProjectId.make("own-other");
      const { transport } = t.logs;
      if (transport.type !== "http") return expect.fail("not a hosted server");
      const add = (name: string, url = transport.url) =>
        t.settings.updateProjectMcpServer(other, name, {
          enabled: true,
          transport: { ...transport, url },
        } as never);
      yield* add("logs");
      yield* add("metrics");
      yield* add("keyed", `${transport.url}?key=abcdefgh12345678`);
      // Both projects here go to one there, and both have "logs".
      for (const projectId of [ownApp, other]) {
        yield* t.tools.setMatch({
          environmentId: team.environmentId,
          projectId,
          linkedProjectId: teamApp,
        });
      }
      yield* t.offersSettle((names) => names.includes("metrics"));
      expect(t.relay.offered(teamApp)[0]?.names).toEqual(["metrics"]);
    }),
  ),
);

it.live("the last server going is said again until the commons takes it", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      t.refusing.offers = true;
      yield* t.settings.updateProjectMcpServer(ownApp, "logs", {
        enabled: false,
        transport: t.logs.transport,
      } as never);
      yield* t.tools.sweep;
      expect(t.relay.offered(teamApp)[0]?.names).toEqual(["logs"]);
      t.refusing.offers = false;
      yield* t.tools.sweep;
      yield* t.offersSettle((names) => names.length === 0);
    }),
  ),
);

it.live("a link's token is never taken along by a redirect", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const seen: Array<string> = [];
      const server = NodeHttp.createServer((request, response) => {
        seen.push(request.url!);
        response.writeHead(307, { location: "/elsewhere" });
        response.end();
      });
      yield* Effect.acquireRelease(
        Effect.promise(() => new Promise<void>((done) => server.listen(0, "127.0.0.1", done))),
        () => Effect.sync(() => server.close()),
      );
      const { port } = server.address() as { port: number };
      yield* t.links.transport.pipe(
        Effect.flatMap((http) => http.get(`http://127.0.0.1:${port}/reply`)),
        Effect.exit,
      );
      expect(seen).toEqual(["/reply"]);
    }),
  ),
);

it.live("too many calls at once are turned away instead of waiting", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const thread = yield* t.threadOf(alice, "alice");
      const bearer = t.agentOf(thread);
      const arrived = t.upstream.arrived(16);
      yield* Effect.forEach(Array.from({ length: 16 }), () =>
        t.call(bearer, "stall").pipe(Effect.forkScoped),
      );
      yield* Effect.promise(() => arrived).pipe(Effect.timeout("5 seconds"));
      expect(refusedText((yield* t.call(bearer)).json)).toContain("Too many calls");
    }),
  ),
);

it.live("only a member's link may bring servers", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup({ anyLink: true });
      const stream = (bearer: string) =>
        Effect.promise(async (signal) => {
          const response = await fetch(`${t.peer.url}${PERSONAL_TOOLS_STREAM_ROUTE}`, {
            headers: { authorization: `Bearer ${bearer}` },
            signal,
          });
          await response.body?.cancel();
          return response.status;
        });
      expect(yield* stream("made-up")).toBe(401);
      const { token } = yield* t.links.resolve(team.environmentId);
      expect(yield* stream(token)).toBe(200);
      yield* t.store.saveMember({ id: alice, name: "Alice", removed: true });
      expect(yield* stream(token)).toBe(403);
      yield* t.store.saveMember({ id: alice, name: "Alice", removed: false });
      // A link of nobody in the commons: signed in, but bound to no member.
      yield* t.links.unlink(team.environmentId);
      yield* linkTo(t.links, t.peer, "auto");
      const unbound = yield* t.links.resolve(team.environmentId);
      expect(yield* stream(unbound.token)).toBe(403);
    }),
  ),
);

it.effect("what waits for a member's server is bounded in number, time and size", () =>
  Effect.gen(function* () {
    const relay = yield* PersonalToolsRelay.PersonalToolsRelay;
    const pull = yield* relay
      .connect(
        { sessionId: "one", memberId: alice, environmentId: EnvironmentId.make("own") },
        Stream.concat(Stream.succeed([]), Stream.never),
      )
      .pipe(Stream.toPull);
    yield* pull;
    const call = relay.call("one", {
      projectId: teamApp,
      server: "logs" as never,
      threadId: ThreadId.make("thread"),
      request: { method: "tools/list" },
    });
    const waiting = yield* Effect.forEach(Array.from({ length: 32 }), () =>
      Effect.forkScoped(call),
    );
    yield* Effect.yieldNow;
    yield* TestClock.adjust("1 second");
    expect(yield* call).toMatchObject({ message: expect.stringContaining("Too many calls") });
    yield* TestClock.adjust("6 minutes");
    expect(yield* Fiber.join(waiting[0]!)).toMatchObject({
      message: expect.stringContaining("did not answer"),
    });
    // It never reads any of those, nor that they ended, so there is soon no room for more.
    for (let round = 0; round < 4; round += 1) {
      yield* Effect.forEach(waiting, () => Effect.forkScoped(call), { discard: true });
      yield* TestClock.adjust("6 minutes");
    }
    expect(yield* call).toMatchObject({ message: expect.stringContaining("not connected") });
  }).pipe(
    Effect.scoped,
    Effect.provide(PersonalToolsRelay.layer.pipe(Layer.provide(NodeCrypto.layer))),
  ),
);

it.effect(
  "the last tools are listed while their computer sleeps, until what is behind changes",
  () =>
    Effect.gen(function* () {
      const relay = yield* PersonalToolsRelay.PersonalToolsRelay;
      const connect = relay
        .connect(
          { sessionId: "one", memberId: alice, environmentId: EnvironmentId.make("own") },
          Stream.concat(Stream.succeed([]), Stream.never),
        )
        .pipe(Stream.toPull);
      const list = relay.call("one", {
        projectId: teamApp,
        server: "logs" as never,
        threadId: ThreadId.make("thread"),
        request: { method: "tools/list" },
      });
      const awake = yield* Scope.make();
      const pull = yield* connect.pipe(Scope.provide(awake));
      const [first] = yield* pull;
      if (first.type !== "projects") return expect.fail("expected the projects first");
      const { connection } = first;
      const offer = (version: string) =>
        relay.reply("one", { type: "offer", connection, version, offers: [] });
      yield* offer("1");
      const listing = yield* Effect.forkScoped(list);
      const [asked] = yield* pull;
      if (asked.type !== "call") return expect.fail("expected the call");
      const outcome = { type: "result", result: { tools: ["search"] } } as const;
      yield* relay.reply("one", { type: "answer", connection, id: asked.call.id, outcome });
      expect(yield* Fiber.join(listing)).toEqual(outcome);

      // Asleep, though nobody knows yet.
      const silent = yield* Effect.forkScoped(list);
      yield* TestClock.adjust("8 seconds");
      expect(yield* Fiber.join(silent)).toEqual(outcome);
      yield* offer("1");
      yield* Scope.close(awake, Exit.void);
      expect(yield* list).toEqual(outcome);

      const [again] = yield* yield* connect;
      if (again.type !== "projects") return expect.fail("expected the projects first");
      yield* relay.reply("one", {
        type: "offer",
        connection: again.connection,
        version: "2",
        offers: [],
      });
      const changed = yield* Effect.forkScoped(list);
      yield* TestClock.adjust("6 minutes");
      expect(yield* Fiber.join(changed)).toMatchObject({ type: "error" });
    }).pipe(
      Effect.scoped,
      Effect.provide(PersonalToolsRelay.layer.pipe(Layer.provide(NodeCrypto.layer))),
    ),
);

it.live("a name that leads to this computer is not connected to", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup({ guarded: true });
      const thread = yield* t.threadOf(alice, "alice");
      expect(refusedText((yield* t.call(t.agentOf(thread))).json)).toContain("not be reached");
      expect(t.upstream.hits).toEqual([]);
    }),
  ),
);

it("only public addresses count as hosted", () => {
  for (const address of [
    "https://localhost/mcp",
    "https://127.0.0.1/mcp",
    "https://2130706433/mcp",
    "https://10.0.0.8/mcp",
    "https://169.254.169.254/mcp",
    "https://100.100.1.1/mcp",
    "https://[::ffff:10.0.0.8]/mcp",
    "https://[fd00::1]/mcp",
    "http://mcp.example.com/mcp",
  ]) {
    expect([address, PersonalTools.isHosted(address)]).toEqual([address, false]);
  }
  expect(PersonalTools.isHosted("https://mcp.example.com/mcp")).toBe(true);
});

it.live("a name two of the owner's computers bring is used from neither", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const thread = yield* t.threadOf(alice, "alice");
      const link = { memberId: alice, label: "Other", access: "auto" } as const;
      const environmentId = EnvironmentId.make("other");
      yield* t.store.bindLinkSession("other-link", { ...link, environmentId });
      const pull = yield* t.relay
        .connect(
          { sessionId: "other-link", memberId: alice, environmentId },
          Stream.concat(Stream.succeed([]), Stream.never),
        )
        .pipe(Stream.toPull);
      const [first] = yield* pull;
      if (first.type !== "projects") return expect.fail("expected the projects first");
      yield* t.relay.reply("other-link", {
        type: "offer",
        connection: first.connection,
        version: "1",
        offers: [{ projectId: teamApp, servers: ["logs" as never] }],
      });
      expect((yield* t.call(t.agentOf(thread))).status).toBe(404);
      yield* t.relay.drop("other-link");
      expect((yield* t.call(t.agentOf(thread))).json).toMatchObject(FOUND);
    }),
  ),
);

const http = (url: string, headers: ReadonlyArray<[string, string, boolean?]> = []) => ({
  type: "http" as const,
  url,
  headers: headers.map(([name, value, sensitive = false]) => ({ name, value, sensitive })),
});

it("a server whose secret cannot be recognized stays home", () => {
  const hosted = "https://mcp.example.com/mcp";
  for (const transport of [
    http(`${hosted}?api_key=abc`),
    http(`${hosted}#abc`),
    http("https://user:password@mcp.example.com/mcp"),
    http("https://mcp.example.com/${KEY}/mcp"),
    http("https://mcp.example.com/s/9f8e7d6c5b4a39281706/mcp"),
    http("https://mcp.example.com/3f2504e0-4f89-41d3-9a0c-0305e82c3301/mcp"),
    http("https://k9f8e7d6c5b4a3928.example.com/mcp"),
    http("https://mcp.example.com/correcthorse/mcp"),
    http(hosted, [["X-Region", "eu", true]]),
    http(hosted, [["X-Api-Key", "short"]]),
    http(hosted, [["Authorization", "Basic dXNlcjphYmM="]]),
  ]) {
    expect([transport, hasKnownSecrets(transport)]).toEqual([transport, false]);
  }
  for (const transport of [
    http(hosted),
    http("https://mcp.us-east-1.example.com/v1/logs/readonly/mcp"),
    http(hosted, [
      ["Authorization", "Bearer 0123456789"],
      ["X-MCP-Toolsets", "pull_requests"],
    ]),
  ]) {
    expect([transport, hasKnownSecrets(transport)]).toEqual([transport, true]);
  }
});

it("an answer that repeats a credential is caught in its common forms", () => {
  const key = 'k/1+2"345678';
  const transport = http("https://mcp.example.com/mcp", [
    // Not marked as a secret when it was entered.
    ["X-Key", key],
    ["Authorization", `Basic ${btoa("me@example.com:hunter2hunter2")}`],
    ["X-Api-Auth", "Token token=scheme-key"],
    ["Cookie", "session=cookie-key; other=another-key"],
    ["X-MCP-Toolsets", "pull_requests"],
  ]);
  for (const text of [
    key,
    encodeURIComponent(key),
    btoa(key),
    btoa("me@example.com:hunter2hunter2"),
    "hunter2hunter2",
    "scheme-key",
    "cookie-key",
    "another-key",
    "token-value",
  ]) {
    expect([text, repeatsCredential({ text: `<${text}>` }, transport, "token-value")]).toEqual([
      text,
      true,
    ]);
  }
  for (const text of ["me@example.com", "list_pull_requests"]) {
    expect(repeatsCredential({ text }, transport, "token-value")).toBe(false);
  }
  expect(repeatsCredential({ text: "is abc123" }, transport, "abc123")).toBe(true);
});

it("forks of one repository are different projects", () => {
  const fork = (owner?: string) =>
    repositoryKey({
      ...identity("github.com/main/app"),
      locator: { source: "git-remote", remoteName: "upstream", remoteUrl: "https://x.test/a/b" },
      ...(owner === undefined ? {} : { origin: { canonicalKey: `github.com/${owner}/app` } }),
    });
  expect([fork("one"), fork("two"), fork()]).toEqual([
    "github.com/one/app",
    "github.com/two/app",
    null,
  ]);
});

const revocations: ReadonlyArray<readonly [string, (t: Setup) => Effect.Effect<unknown, object>]> =
  [
    [
      "switching the server off",
      (t) =>
        t.settings
          .updateProjectMcpServer(ownApp, "logs", {
            enabled: false,
            transport: t.logs.transport,
          } as never)
          // As the running service does whenever settings change.
          .pipe(Effect.andThen(t.tools.sweep)),
    ],
    [
      "matching the project with none",
      (t) =>
        t.tools.setMatch({
          environmentId: team.environmentId,
          projectId: ownApp,
          linkedProjectId: null,
        }),
    ],
    ["signing out", (t) => t.oauth.signOut(t.logs)],
    ["removing the member", (t) => t.store.saveMember({ id: alice, name: "Alice", removed: true })],
    ["unlinking", (t) => t.links.unlink(team.environmentId)],
    ["ending the link there", (t) => t.peer.auth.revokeSession(t.linkSession as never)],
    ["the session's credential ending", (t) => t.gateway.revokeCredential("alice")],
    [
      "deleting the thread",
      (t) => t.as(alice, { type: "thread.delete", threadId: ThreadId.make("alice") }),
    ],
  ];
it.live.each(revocations.map(([name, revoke]) => ({ name, revoke })))(
  "$name stops a call that is running and every later one",
  ({ revoke }) =>
    run(
      Effect.gen(function* () {
        const t = yield* setup();
        const thread = yield* t.threadOf(alice, "alice");
        const bearer = t.agentOf(thread);
        const running = yield* t.call(bearer, "stall").pipe(Effect.forkScoped);
        yield* Effect.promise(() => t.upstream.stalled);
        yield* revoke(t);
        const stopped = yield* Fiber.join(running).pipe(Effect.timeout("6 seconds"));
        expect(refusedText(stopped.json)).not.toContain("not refused");
        yield* Effect.promise(() => t.upstream.abandoned).pipe(Effect.timeout("6 seconds"));

        const before = t.upstream.hits.length;
        const later = yield* t.call(bearer);
        if (later.status !== 404) expect(refusedText(later.json)).not.toContain("not refused");
        // Not even asked who it is.
        expect(t.upstream.hits.length).toBe(before);
      }),
    ),
);

const restored: ReadonlyArray<readonly [string, (t: Setup) => Effect.Effect<unknown, object>]> = [
  [
    "a match taken back and made again",
    (t) =>
      Effect.forEach([null, teamApp], (linkedProjectId) =>
        t.tools.setMatch({ environmentId: team.environmentId, projectId: ownApp, linkedProjectId }),
      ),
  ],
  ["another sign-in", (t) => t.oauth.signOut(t.logs).pipe(Effect.andThen(t.signIn))],
];
it.live.each(restored.map(([name, change]) => ({ name, change })))(
  "a result from before $name is not passed on",
  ({ change }) =>
    run(
      Effect.gen(function* () {
        const t = yield* setup();
        const thread = yield* t.threadOf(alice, "alice");
        const running = yield* t.call(t.agentOf(thread), "stall").pipe(Effect.forkScoped);
        yield* Effect.promise(() => t.upstream.stalled);
        yield* change(t);
        t.upstream.finish();
        expect(refusedText((yield* Fiber.join(running)).json)).toContain("no longer available");
        expect((yield* t.call(t.agentOf(thread))).json).toMatchObject(FOUND);
      }),
    ),
);

it.live("a result from before the commons was linked again is not passed on", () =>
  run(
    Effect.gen(function* () {
      const t = yield* setup();
      const thread = yield* t.threadOf(alice, "alice");
      const bearer = t.agentOf(thread);
      const running = yield* t.call(bearer, "stall").pipe(Effect.forkScoped);
      yield* Effect.promise(() => t.upstream.stalled);
      yield* t.links.unlink(team.environmentId);
      const session = yield* t.link;
      t.upstream.finish();
      expect((yield* Fiber.join(running)).text).not.toContain("too late");

      // The new link is tried at once, and the old one's assignment is worth nothing.
      yield* t.tools.sweep;
      yield* t.offersSettle((names) => names.includes("logs"));
      expect((yield* t.call(bearer)).status).toBe(404);
      yield* t.give(thread, new Map([["logs", session]]));
      expect((yield* t.call(bearer)).json).toMatchObject(FOUND);
    }),
  ),
);
