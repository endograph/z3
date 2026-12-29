// oxlint-disable effecttsgo/global-json-in-effect -- plain data already decoded, compared as text
// The owner's side. MCP servers someone added to a project here also work in their own threads for
// that project in a commons they linked. This server connects out, keeps every credential and makes
// the calls. Whose thread asks is the commons's word; what it may ask for is decided here.
import * as NodeNet from "node:net";

import {
  type McpHttpTransport,
  McpServerName,
  type ResolvedMcpServer,
} from "@t3tools/contracts/agentTools";
import { type EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import {
  PERSONAL_TOOLS_REPLY_ROUTE,
  PERSONAL_TOOLS_STREAM_ROUTE,
  type PersonalToolsCall,
  PersonalToolsError,
  PersonalToolsEvent,
  type PersonalToolsMatches,
  type PersonalToolsMatchInput,
  type PersonalToolsOutcome,
  type PersonalToolsProject,
  type PersonalToolsReply,
} from "@t3tools/contracts/personalTools";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sse from "effect/encoding/Sse";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { expandEnvironmentReferences } from "../mcp/mcpEnvironmentReferences.ts";
import { resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { callUpstream, UpstreamError } from "./callUpstream.ts";
import { hasKnownSecrets, repeatsCredential } from "./credentials.ts";
import { projectRepository } from "./projectRepository.ts";
import { whileAllowed } from "./whileAllowed.ts";

const SWEEP_INTERVAL = "15 seconds";
const SILENT_STREAM_TIMEOUT = Duration.seconds(75);
const CONNECT_TIMEOUT = "15 seconds";
const CALL_TIMEOUT = "5 minutes";
/** Doubled each time a link cannot be used, up to this. */
const LONGEST_PAUSE_MS = 2 * 60_000;
const CONCURRENT_CALLS = 16;
const FAILURES = {
  failed: "The tool's server answered with an error.",
  too_large: "The tool answered with more than fits.",
  unreachable: "The tool's server could not be reached from its owner's T3 Code server.",
};

const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.toCodecJson(PersonalToolsEvent)),
);

interface BroughtServer {
  readonly name: ResolvedMcpServer["name"];
  readonly transport: McpHttpTransport;
}

interface Connection {
  readonly id: string;
  readonly linkedAt: number;
  readonly url: string;
  readonly token: string;
  readonly projects: ReadonlyArray<PersonalToolsProject>;
  /** What was last offered: the project here behind each server's name, by project there. */
  offers: ReadonlyMap<ProjectId, ReadonlyMap<string, ProjectId | undefined>>;
  said: string;
}

export class PersonalTools extends Context.Service<
  PersonalTools,
  {
    /** Keeps this server connected to linked commons while a project has servers to bring. */
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    /** Connects, disconnects and offers as links, settings and projects now stand. */
    readonly sweep: Effect.Effect<void>;
    readonly matches: (
      projectId: ProjectId,
    ) => Effect.Effect<PersonalToolsMatches, PersonalToolsError>;
    readonly setMatch: (input: PersonalToolsMatchInput) => Effect.Effect<void, PersonalToolsError>;
  }
>()("t3/personalTools/PersonalTools") {}

const refused = (message: string): PersonalToolsOutcome => ({
  type: "error",
  code: -32000,
  message,
});

/**
 * Hosted servers only: one on this computer or its network would open that to the commons. This
 * reads the address; the client checks every name again as it connects.
 */
export const isHosted = (address: string) => {
  const url = URL.parse(address);
  if (url?.protocol !== "https:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return NodeNet.isIP(host) === 0
    ? host !== "localhost" && !host.endsWith(".localhost")
    : McpWebhookTransport.isGloballyRoutable(host);
};

export const makeWith = Effect.fn("PersonalTools.make")(function* (options: {
  /** Tests bring a server on a local port. */
  readonly isHosted: (address: string) => boolean;
  /** Reaches the servers themselves, never the commons. */
  readonly upstream: HttpClient.HttpClient;
}) {
  const links = yield* PeerLinks.PeerLinks;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const http = yield* links.transport;
  const projects = yield* ProjectService.ProjectService;
  const environment = yield* HostProcess.Environment;
  const sql = yield* SqlClient.SqlClient;
  // Outside the numbered migrations, like the commons tables, so upstream can add its own.
  yield* sql`CREATE TABLE IF NOT EXISTS personal_tool_matches (
    environment_id TEXT NOT NULL, project_id TEXT NOT NULL, linked_project_id TEXT,
    PRIMARY KEY (environment_id, project_id))`.pipe(Effect.orDie);
  const files = Context.make(FileSystem.FileSystem, yield* FileSystem.FileSystem).pipe(
    Context.add(Path.Path, yield* Path.Path),
    Context.add(
      RepositoryIdentityResolver.RepositoryIdentityResolver,
      yield* RepositoryIdentityResolver.RepositoryIdentityResolver,
    ),
  );
  const connections = new Map<EnvironmentId, Connection>();
  /** Links that could not be used, by when they were made: a new one is tried at once. */
  const pauses = new Map<
    EnvironmentId,
    { readonly linkedAt: number; readonly until: number; readonly length: number }
  >();
  /** Links where nothing of ours is offered, by when they were made. */
  const cleared = new Map<EnvironmentId, number>();
  /** Names what is behind each commons's offers, without saying it. */
  const versions = new Map<EnvironmentId, { readonly behind: string; readonly id: string }>();
  const random = yield* SecureRandom.SecureRandom;
  const running = yield* FiberMap.make<EnvironmentId>();
  /** Moves when a project's match is changed, so a call begun before cannot end after. */
  const matchGenerations = new Map<ProjectId, number>();

  const allowedHere = () =>
    links.disabled === undefined &&
    settingsService.managedPolicy?.limits?.linkedEnvironments !== false &&
    managedCapabilityDenial(settingsService.managedPolicy, "mcpGateway") === undefined;

  /** The project's own enabled servers, references filled in. Environment-wide ones stay here. */
  const serversOf = (
    settings: ServerSettingsValue,
    projectId: ProjectId,
  ): ReadonlyArray<BroughtServer> => {
    const own = settings.projectSettingsOverrides[projectId]?.mcpServers ?? {};
    if (!Object.values(own).some(({ transport }) => transport?.type === "http")) return [];
    return expandEnvironmentReferences(
      resolveAgentTools(settings, projectId).servers.filter(
        ({ name, transport }) =>
          Object.hasOwn(own, name) &&
          own[name]!.transport !== undefined &&
          !(transport.type === "http" && transport.url.includes("${")),
      ),
      (name) => environment[name],
    ).servers.flatMap(({ name, transport }) =>
      transport.type === "http" && options.isHosted(transport.url) && hasKnownSecrets(transport)
        ? [{ name, transport }]
        : [],
    );
  };

  /** Projects here with servers to bring. */
  const bringing = Effect.fnUntraced(function* () {
    const settings = yield* settingsService.getSettings;
    const servers = new Map(
      Object.keys(settings.projectSettingsOverrides).flatMap((key) => {
        const id = ProjectId.make(key);
        const own = serversOf(settings, id);
        return own.length === 0 ? [] : [[id, own] as const];
      }),
    );
    if (servers.size === 0) return [];
    const shells = yield* projects.listShells({ projectIds: [...servers.keys()] });
    return yield* Effect.forEach(
      shells.filter((shell) => shell.archivedAt == null),
      (shell) =>
        Effect.map(projectRepository(shell).pipe(Effect.provide(files)), (repository) => ({
          id: shell.id,
          workspaceRoot: shell.workspaceRoot,
          repository,
          servers: servers.get(shell.id) ?? [],
        })),
    );
  });
  type Bringing = Effect.Success<ReturnType<typeof bringing>>;

  /** Projects matched by the person, null for one matched with none. */
  const chosenFor = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const rows = yield* sql<{
      readonly project_id: ProjectId;
      readonly linked_project_id: ProjectId | null;
    }>`SELECT project_id, linked_project_id FROM personal_tool_matches
       WHERE environment_id = ${environmentId}`;
    return new Map(rows.map((row) => [row.project_id, row.linked_project_id]));
  });

  /** The project there each project here goes with: the chosen one, else the same repository. */
  const matchesWith = (
    chosen: ReadonlyMap<ProjectId, ProjectId | null>,
    linked: ReadonlyArray<PersonalToolsProject>,
    local: Bringing,
  ) => {
    const taken = new Set(chosen.values());
    return new Map(
      local.flatMap(({ id, repository }): Array<[ProjectId, ProjectId]> => {
        const there = linked.filter((project) =>
          chosen.has(id)
            ? project.id === chosen.get(id)
            : repository !== null && project.repository === repository && !taken.has(project.id),
        );
        const here = local.filter((project) => project.repository === repository);
        return there.length === 1 && (chosen.has(id) || here.length === 1)
          ? [[id, there[0]!.id]]
          : [];
      }),
    );
  };

  const reply = Effect.fnUntraced(function* ({ url, token }: Connection, body: PersonalToolsReply) {
    yield* HttpClient.withScope(http)
      .execute(
        HttpClientRequest.post(`${url}${PERSONAL_TOOLS_REPLY_ROUTE}`).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      )
      .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.timeout("30 seconds"));
  }, Effect.scoped);

  const offer = Effect.fn("PersonalTools.offer")(
    function* (environmentId: EnvironmentId, local: Bringing) {
      const connection = connections.get(environmentId);
      if (connection === undefined) return;
      const matched = matchesWith(yield* chosenFor(environmentId), connection.projects, local);
      const offers = new Map<ProjectId, Map<string, ProjectId | undefined>>();
      const behind: Array<unknown> = [];
      for (const [id, linkedId] of matched) {
        const names = offers.get(linkedId) ?? new Map<string, ProjectId | undefined>();
        for (const server of local.find((project) => project.id === id)!.servers) {
          const { name } = server;
          const { generation } = yield* oauth.grant(server);
          behind.push([linkedId, id, matchGenerations.get(id), generation, server]);
          // Two projects here can go to one there. A name both have would not say which is meant.
          names.set(name, names.has(name) ? undefined : id);
        }
        offers.set(linkedId, names);
      }
      connection.offers = offers;
      const listed = [...offers].map(([projectId, names]) => ({
        projectId,
        servers: [...names]
          .flatMap(([name, id]) => (id === undefined ? [] : [McpServerName.make(name)]))
          .toSorted(),
      }));
      const before = versions.get(environmentId);
      const now = JSON.stringify(behind);
      const version = before?.behind === now ? before.id : yield* random.uuidV4();
      versions.set(environmentId, { behind: now, id: version });
      if (local.length > 0) cleared.delete(environmentId);
      const said = JSON.stringify([version, listed]);
      if (connection.said !== said) {
        yield* reply(connection, {
          type: "offer",
          connection: connection.id,
          version,
          offers: listed,
        });
        connection.said = said;
      }
      if (local.length === 0) cleared.set(environmentId, connection.linkedAt);
    },
    Effect.ignore({ log: "Warn", message: "Could not offer personal MCP servers to a commons." }),
  );

  /**
   * What a call may use as everything stands now, or why not. `key` changes with the project's
   * match, the server's setup and every sign-in or sign-out.
   */
  const admit = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    linkedAt: number,
    call: PersonalToolsCall,
  ) {
    const link = yield* links.get(environmentId);
    if (
      !allowedHere() ||
      Option.isNone(link) ||
      DateTime.toEpochMillis(link.value.linkedAt) !== linkedAt ||
      DateTime.toEpochMillis(link.value.expiresAt) <= (yield* Clock.currentTimeMillis)
    ) {
      return "The link to this commons has ended.";
    }
    const projectId = connections.get(environmentId)?.offers.get(call.projectId)?.get(call.server);
    const server =
      projectId === undefined
        ? undefined
        : serversOf(yield* settingsService.getSettings, projectId).find(
            ({ name }) => name === call.server,
          );
    if (projectId === undefined || server === undefined) {
      return `${call.server} is not set up for this project on its owner's T3 Code server.`;
    }
    const { expected, generation } = yield* oauth.grant(server);
    const matched = matchGenerations.get(projectId) ?? 0;
    return {
      server,
      signInExpected: expected || server.transport.oauth !== undefined,
      key: JSON.stringify([projectId, matched, generation, server]),
    };
  });

  const run = Effect.fn("PersonalTools.run")(function* (
    environmentId: EnvironmentId,
    linkedAt: number,
    call: PersonalToolsCall,
  ) {
    const admitted = yield* admit(environmentId, linkedAt, call);
    if (typeof admitted === "string") return refused(admitted);
    const { server, signInExpected, key } = admitted;
    const signIn = refused(
      `${server.name} needs its owner to sign in again, in T3 Code on their own server.`,
    );
    const token = yield* oauth.accessToken(server);
    // One that has a sign-in is never asked as nobody, though it might answer.
    if (token === undefined && signInExpected) return signIn;
    const attempt = (credential: string | undefined) =>
      callUpstream(options.upstream, server.transport, credential, call.request).pipe(
        Effect.map((result): PersonalToolsOutcome =>
          repeatsCredential(result, server.transport, credential)
            ? refused(`${server.name} answered with its own credential, so nothing was passed on.`)
            : { type: "result", result },
        ),
      );
    if (call.request.method === "tools/call") {
      yield* Effect.logInfo("A thread in a commons used a personal MCP server.", {
        environmentId,
        threadId: call.threadId,
        server: server.name,
        tool: call.request.name,
      });
    }
    const gone = refused(`${server.name} is no longer available to this thread.`);
    return yield* whileAllowed(
      attempt(token).pipe(
        Effect.catchIf(
          (error) => error.reason === "unauthorized" && token !== undefined,
          () =>
            Effect.flatMap(oauth.accessToken(server, token), (next) =>
              next === undefined || next === token
                ? new UpstreamError({ reason: "unauthorized" })
                : attempt(next),
            ),
        ),
        Effect.timeoutOrElse({
          duration: CALL_TIMEOUT,
          orElse: () => Effect.succeed(refused(`${server.name} took longer than five minutes.`)),
        }),
        Effect.catch(({ reason }) =>
          Effect.succeed(reason === "unauthorized" ? signIn : refused(FAILURES[reason])),
        ),
      ),
      Effect.map(
        admit(environmentId, linkedAt, call),
        (now) => typeof now !== "string" && now.key === key,
      ),
      gone,
    );
  });

  const connect = Effect.fn("PersonalTools.connect")(function* (environmentId: EnvironmentId) {
    const { link, url, token, isCommons } = yield* links.resolve(environmentId);
    const linkedAt = DateTime.toEpochMillis(link.linkedAt);
    // Tools go to a commons the person linked, never to just any environment.
    if (!isCommons) return void cleared.set(environmentId, linkedAt);
    const response = yield* HttpClient.withScope(http)
      .execute(
        HttpClientRequest.get(`${url}${PERSONAL_TOOLS_STREAM_ROUTE}`).pipe(
          HttpClientRequest.bearerToken(token),
        ),
      )
      .pipe(Effect.timeout(CONNECT_TIMEOUT));
    if (response.status !== 200) return;
    pauses.delete(environmentId);
    const renewed = Option.flatMap(
      Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
      DateTime.make,
    );
    if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
    yield* Effect.addFinalizer(() => Effect.sync(() => connections.delete(environmentId)));
    const calls = yield* FiberMap.make<string>();
    yield* response.stream.pipe(
      Stream.timeoutOrElse({
        duration: SILENT_STREAM_TIMEOUT,
        orElse: () => Stream.fail(new Cause.TimeoutError()),
      }),
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.runForEach((message) => {
        const event = decodeEvent(message.data);
        if (Option.isNone(event)) return Effect.void;
        switch (event.value.type) {
          case "projects":
            connections.set(environmentId, {
              offers: new Map(),
              said: "",
              ...connections.get(environmentId),
              id: event.value.connection,
              linkedAt,
              url,
              token,
              projects: event.value.projects,
            });
            return bringing().pipe(
              Effect.flatMap((local) => offer(environmentId, local)),
              Effect.ignore({ log: "Warn" }),
            );
          case "cancel":
            return FiberMap.remove(calls, event.value.id);
          case "call": {
            const { call } = event.value;
            const connection = connections.get(environmentId);
            if (connection === undefined) return Effect.void;
            const answer = (outcome: PersonalToolsOutcome) =>
              reply(connection, {
                type: "answer",
                connection: connection.id,
                id: call.id,
                outcome,
              }).pipe(Effect.ignore({ log: "Debug" }));
            // Answered in line, so a commons that asks for more only holds itself up.
            const start = FiberMap.run(
              calls,
              call.id,
              run(environmentId, linkedAt, call).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning("A personal MCP call failed.", cause).pipe(
                        Effect.as(refused("The owner's T3 Code server could not run this.")),
                      ),
                ),
                Effect.flatMap(answer),
              ),
            );
            return Effect.flatMap(FiberMap.size(calls), (size) =>
              size < CONCURRENT_CALLS
                ? Effect.asVoid(start)
                : answer(refused("Too many calls are already running for this person.")),
            );
          }
        }
      }),
    );
  }, Effect.scoped);

  const sweep = Effect.gen(function* () {
    const allowed = allowedHere();
    const local = allowed ? yield* bringing() : [];
    const linked = new Map<EnvironmentId, number>();
    for (const { environmentId } of allowed ? yield* links.names : []) {
      const link = yield* links.get(environmentId);
      if (Option.isSome(link)) {
        linked.set(environmentId, DateTime.toEpochMillis(link.value.linkedAt));
      }
    }
    yield* Effect.forEach(connections.keys(), (environmentId) => offer(environmentId, local), {
      discard: true,
    });
    const isDone = (environmentId: EnvironmentId) =>
      !linked.has(environmentId) ||
      (local.length === 0 && cleared.get(environmentId) === linked.get(environmentId));
    for (const [environmentId] of running) {
      if (isDone(environmentId)) yield* FiberMap.remove(running, environmentId);
    }
    const now = yield* Clock.currentTimeMillis;
    for (const [environmentId, linkedAt] of linked) {
      if (isDone(environmentId) || (yield* FiberMap.has(running, environmentId))) continue;
      const pause = pauses.get(environmentId);
      const isSame = pause?.linkedAt === linkedAt;
      if (isSame && pause.until > now) continue;
      // Until it connects, which takes this away.
      const length = isSame ? Math.min(pause.length * 2, LONGEST_PAUSE_MS) : 15_000;
      pauses.set(environmentId, { linkedAt, until: now + length, length });
      yield* FiberMap.run(
        running,
        environmentId,
        connect(environmentId).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logDebug("A commons is not reachable for personal MCP servers.", cause),
          ),
        ),
      );
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Personal MCP servers could not be kept up to date.", cause),
    ),
    Effect.withSpan("PersonalTools.sweep"),
  );

  const storage = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logWarning("Project matches could not be read.", cause)),
      Effect.mapError(
        () => new PersonalToolsError({ message: "Linked projects could not be read or saved." }),
      ),
    );

  return PersonalTools.of({
    sweep,
    start: Effect.gen(function* () {
      yield* forkParked(sweep.pipe(Effect.repeat(Schedule.spaced(SWEEP_INTERVAL))));
      yield* forkParked(settingsService.streamChanges.pipe(Stream.runForEach(() => sweep)));
    }),
    matches: Effect.fn("PersonalTools.matches")(function* (projectId) {
      return yield* storage(
        Effect.gen(function* () {
          const local = yield* bringing();
          const project = local.find(({ id }) => id === projectId);
          if (project === undefined || !allowedHere()) return { commons: [], servers: [] };
          const commons = yield* Effect.forEach(yield* links.names, ({ environmentId, label }) =>
            Effect.gen(function* () {
              const connection = connections.get(environmentId);
              const linked = connection?.projects ?? [];
              const chosen = yield* chosenFor(environmentId);
              if (connection === undefined && !chosen.has(projectId)) return [];
              return [
                {
                  environmentId,
                  label,
                  connected: connection !== undefined,
                  projects: linked,
                  linkedProjectId: matchesWith(chosen, linked, local).get(projectId) ?? null,
                  chosen: chosen.has(projectId),
                },
              ];
            }),
          );
          return { commons: commons.flat(), servers: project.servers.map(({ name }) => name) };
        }),
      );
    }),
    setMatch: Effect.fn("PersonalTools.setMatch")(function* (input) {
      const { environmentId, projectId, linkedProjectId } = input;
      const link = yield* storage(links.get(environmentId));
      if (Option.isNone(link)) {
        return yield* new PersonalToolsError({ message: "That environment is no longer linked." });
      }
      if (
        linkedProjectId != null &&
        connections.get(environmentId)?.projects.some(({ id }) => id === linkedProjectId) !== true
      ) {
        return yield* new PersonalToolsError({
          message: "That project is not in the commons any more, or the commons is offline.",
        });
      }
      yield* storage(
        linkedProjectId === undefined
          ? sql`DELETE FROM personal_tool_matches
              WHERE environment_id = ${environmentId} AND project_id = ${projectId}`
          : sql`INSERT INTO personal_tool_matches (environment_id, project_id, linked_project_id)
              VALUES (${environmentId}, ${projectId}, ${linkedProjectId})
              ON CONFLICT(environment_id, project_id)
              DO UPDATE SET linked_project_id = excluded.linked_project_id`,
      );
      matchGenerations.set(projectId, (matchGenerations.get(projectId) ?? 0) + 1);
      yield* sweep;
    }),
  });
});

export const layer = Layer.effect(
  PersonalTools,
  Effect.flatMap(HttpClient.HttpClient, (upstream) => makeWith({ isHosted, upstream })),
).pipe(Layer.provide(McpWebhookTransport.make([]).layerClient));
