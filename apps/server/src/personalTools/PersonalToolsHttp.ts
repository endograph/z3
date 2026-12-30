// A commons lets a member's agents use the MCP servers of that member's own project. `personalAccess`
// answers for every request, and the member's own server, which holds the credentials, checks again.
import { McpServerName } from "@t3tools/contracts/agentTools";
import {
  PERSONAL_TOOLS_REPLY_ROUTE,
  PERSONAL_TOOLS_STREAM_ROUTE,
  PersonalToolsEvent,
  PersonalToolsReply,
  PersonalToolsRequest,
} from "@t3tools/contracts/personalTools";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as MultiplayerStore from "../multiplayer/MultiplayerStore.ts";
import { admitLink, refusal, withLinkExpiry } from "../peer/linkAdmission.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { personalAccess } from "./access.ts";
import * as PersonalToolsRelay from "./PersonalToolsRelay.ts";
import { projectRepository } from "./projectRepository.ts";
import { whileAllowed } from "./whileAllowed.ts";

const PERSONAL_TOOLS_PATH_PREFIX = "/mcp/own/";

/** A tool result with an image or a long page still fits; the member's server cuts off sooner. */
const MAX_REPLY = ByteSize.bytes(12 * 1024 * 1024);
/** Queued for the member's server, so this bounds what a slow one makes the commons hold. */
const MAX_REQUEST = ByteSize.bytes(1024 * 1024);
const PROJECTS_INTERVAL = "30 seconds";

const encodeEvent = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(PersonalToolsEvent)),
);
const decodeReply = Schema.decodeUnknownEffect(PersonalToolsReply);

const admitMemberLink = Effect.gen(function* () {
  const admission = yield* admitLink;
  if (HttpServerResponse.isHttpServerResponse(admission)) return admission;
  const store = yield* MultiplayerStore.MultiplayerStore;
  if (!store.isShared()) return refusal(403, "commons_required");
  const { sessionId } = admission.client;
  const link = store.linkSession(sessionId);
  if (link === undefined || !(yield* store.isLinkActive(link))) {
    return refusal(403, "member_required");
  }
  return { ...admission, sessionId, link };
});

const handleStream = Effect.gen(function* () {
  const admission = yield* admitMemberLink;
  if (HttpServerResponse.isHttpServerResponse(admission)) return admission;
  const relay = yield* PersonalToolsRelay.PersonalToolsRelay;
  const projects = yield* ProjectService.ProjectService;
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof projectRepository>>>();
  const listed = projects.listShells().pipe(
    Effect.flatMap((shells) =>
      Effect.forEach(
        shells.filter((shell) => shell.archivedAt == null),
        (shell) =>
          Effect.map(projectRepository(shell), (repository) => ({
            id: shell.id,
            title: shell.title,
            repository,
          })),
        { concurrency: 4 },
      ),
    ),
    Effect.provide(context),
    Effect.option,
  );
  const { sessionId, link } = admission;
  const events = relay
    .connect(
      { sessionId, memberId: link.memberId, environmentId: link.environmentId },
      Stream.tick(PROJECTS_INTERVAL).pipe(
        Stream.mapEffect(() => listed),
        Stream.filter(Option.isSome),
        Stream.map((shells) => shells.value),
        Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
      ),
    )
    .pipe(Stream.interruptWhen(admission.revoked.pipe(Effect.andThen(relay.drop(sessionId)))));
  return withLinkExpiry(eventStreamResponse(events, encodeEvent), admission.linkExpiresAt);
});

const handleReply = Effect.gen(function* () {
  const admission = yield* admitMemberLink;
  if (HttpServerResponse.isHttpServerResponse(admission)) return admission;
  const relay = yield* PersonalToolsRelay.PersonalToolsRelay;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const reply = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_REPLY),
    Effect.flatMap(decodeReply),
    Effect.option,
  );
  if (Option.isNone(reply)) return refusal(400, "invalid_request");
  return (yield* relay.reply(admission.sessionId, reply.value))
    ? HttpServerResponse.empty({ status: 204 })
    : refusal(409, "not_connected");
});

const RpcMessage = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});
const decodeRpcMessage = Schema.decodeUnknownOption(RpcMessage);
const decodeRequest = Schema.decodeUnknownOption(PersonalToolsRequest);
const isServerName = Schema.is(McpServerName);

const NOT_AVAILABLE = "This MCP server is not available to this thread.";

const instructions = (server: string) =>
  `"${server}" belongs to the person who owns this thread. Its calls run on their own T3 Code server with their account there. Everyone in this commons can read what the tools return here.`;

const handleAgent = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
  const server = request.url.split("?", 1)[0]!.slice(PERSONAL_TOOLS_PATH_PREFIX.length);
  if (!isServerName(server)) return HttpServerResponse.empty({ status: 404 });
  if (request.method !== "POST") {
    return HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } });
  }
  const bearer = parseBearerToken(request) ?? "";
  const check = personalAccess(bearer, server);
  const access = yield* check;
  if (access === "unknown") return refusal(401, "invalid_mcp_credential");
  if (access === undefined) return HttpServerResponse.empty({ status: 404 });
  const message = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_REQUEST),
    Effect.map(decodeRpcMessage),
    Effect.orElseSucceed(() => Option.none()),
  );
  const answer = (body: Record<string, unknown>, id: string | number | null) =>
    HttpServerResponse.jsonUnsafe(
      { jsonrpc: "2.0", id, ...body },
      { headers: { "cache-control": "no-store" } },
    );
  const failed = (code: number, text: string, id: string | number | null) =>
    answer({ error: { code, message: text } }, id);
  if (Option.isNone(message)) return failed(-32600, "Invalid request.", null);
  const { id, method, params } = message.value;
  if (id === undefined) return HttpServerResponse.empty({ status: 202 });
  if (method === "ping") return answer({ result: {} }, id);
  if (method === "initialize") {
    return answer(
      {
        result: {
          // Tools alone are the same in every version.
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: server, version: "1" },
          instructions: instructions(server),
        },
      },
      id,
    );
  }
  const asked = decodeRequest({ ...params, method });
  if (Option.isNone(asked)) {
    return method === "tools/list" || method === "tools/call"
      ? failed(-32602, "Invalid parameters.", id)
      : failed(-32601, "This server only offers tools.", id);
  }
  const isCall = asked.value.method === "tools/call";
  // An agent reads why a call was refused, where a protocol error can end its turn.
  const refuse = (text: string) =>
    isCall
      ? answer({ result: { content: [{ type: "text", text }], isError: true } }, id)
      : failed(-32000, text, id);
  const relay = yield* PersonalToolsRelay.PersonalToolsRelay;
  const outcome = yield* whileAllowed(
    relay.call(access.linkSessionId, {
      projectId: access.projectId,
      threadId: access.threadId,
      server,
      request: asked.value,
    }),
    Effect.map(
      check,
      (now) =>
        typeof now === "object" &&
        now.linkSessionId === access.linkSessionId &&
        now.projectId === access.projectId,
    ),
    undefined,
  );
  if (outcome === undefined) return refuse(NOT_AVAILABLE);
  if (outcome.type === "result") return answer({ result: outcome.result }, id);
  return outcome.code === -32000
    ? refuse(outcome.message)
    : failed(outcome.code, outcome.message, id);
}).pipe(Effect.orElseSucceed(() => refusal(500, "personal_tools_failed")));

/** Forgets what a link offered once its session ended here, connected or not. */
const layerForgetEndedLinks = Layer.effectDiscard(
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const relay = yield* PersonalToolsRelay.PersonalToolsRelay;
    yield* sessions.streamChanges.pipe(
      Stream.runForEach((change) =>
        change.type === "clientRemoved" ? relay.drop(change.sessionId) : Effect.void,
      ),
      Effect.forkScoped,
    );
  }),
);

export const layer = Layer.mergeAll(
  layerForgetEndedLinks,
  HttpRouter.add("GET", PERSONAL_TOOLS_STREAM_ROUTE, handleStream),
  HttpRouter.add("POST", PERSONAL_TOOLS_REPLY_ROUTE, handleReply),
  HttpRouter.add("*", `${PERSONAL_TOOLS_PATH_PREFIX}*`, handleAgent),
);
