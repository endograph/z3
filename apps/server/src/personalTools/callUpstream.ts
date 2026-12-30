// One MCP request from T3 itself to a server the user configured, in a session of its own.
import type { McpHttpTransport } from "@t3tools/contracts/agentTools";
import { mcpServerVariableRecord } from "@t3tools/contracts/agentTools";
import type { PersonalToolsRequest } from "@t3tools/contracts/personalTools";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Sse from "effect/encoding/Sse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

const PROTOCOL_VERSION = "2025-06-18";
const SESSION_HEADER = "mcp-session-id";
const MAX_RESULT_BYTES = 8 * 1024 * 1024;
const MAX_LIST_PAGES = 20;

export class UpstreamError extends Schema.TaggedError<UpstreamError>()("UpstreamError", {
  reason: Schema.Literals(["unauthorized", "too_large", "unreachable", "failed"]),
}) {}

const Reply = Schema.Struct({
  id: Schema.Union([Schema.String, Schema.Number]),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Unknown),
});
type Reply = typeof Reply.Type;
const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply));
const decodeInitialized = Schema.decodeUnknownOption(
  Schema.Struct({ protocolVersion: Schema.String }),
);

const decodeList = Schema.decodeUnknownOption(
  Schema.Struct({
    tools: Schema.Array(Schema.Json),
    nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);
const isRpcError = Schema.is(Schema.Struct({ message: Schema.String }));

const unreachable = () => new UpstreamError({ reason: "unreachable" });

/** The body's text, refused once it passes the limit. */
const boundedText = (response: HttpClientResponse.HttpClientResponse) => {
  let size = 0;
  return response.stream.pipe(
    Stream.mapError(unreachable),
    Stream.mapEffect((chunk) => {
      size += chunk.byteLength;
      return size > MAX_RESULT_BYTES
        ? Effect.fail(new UpstreamError({ reason: "too_large" }))
        : Effect.succeed(chunk);
    }),
    Stream.decodeText,
  );
};

const readReply = (response: HttpClientResponse.HttpClientResponse, id: number) => {
  const text = boundedText(response);
  const replies = response.headers["content-type"]?.startsWith("text/event-stream")
    ? text.pipe(
        Stream.pipeThroughChannel(Sse.decode()),
        Stream.mapError((error) => (error._tag === "UpstreamError" ? error : unreachable())),
        Stream.filterMap((event) =>
          Option.match(decodeReply(event.data), {
            onNone: () => Result.failVoid,
            onSome: (reply) => Result.succeed(reply),
          }),
        ),
        Stream.filter((reply) => reply.id === id),
        Stream.runHead,
      )
    : Stream.mkString(text).pipe(
        Effect.map(decodeReply),
        Effect.map(Option.filter((reply) => reply.id === id)),
      );
  return replies.pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(unreachable()),
        onSome: (reply: Reply) => Effect.succeed(reply),
      }),
    ),
  );
};

/**
 * Sends one request in a fresh MCP session and ends it. The client offers no capabilities, so the
 * server cannot ask it for anything. A redirect is refused: it would carry the credential on.
 */
export const callUpstream = Effect.fn("PersonalTools.callUpstream")(function* (
  client: HttpClient.HttpClient,
  transport: McpHttpTransport,
  token: string | undefined,
  asked: PersonalToolsRequest,
) {
  const http = HttpClient.withScope(client);
  const headers = Object.fromEntries(
    Object.entries(mcpServerVariableRecord(transport.headers)).filter(
      ([name]) => token === undefined || name.toLowerCase() !== "authorization",
    ),
  );
  let session: Record<string, string> = {};
  const send = Effect.fnUntraced(function* (method: "POST" | "DELETE", body?: unknown) {
    let request = HttpClientRequest.make(method)(transport.url).pipe(
      HttpClientRequest.setHeaders({
        ...headers,
        ...session,
        accept: "application/json, text/event-stream",
      }),
    );
    if (token !== undefined) request = HttpClientRequest.bearerToken(request, token);
    if (body !== undefined) request = HttpClientRequest.bodyJsonUnsafe(request, body);
    const response = yield* http.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      // Spans and trace headers would record the address, which can hold a key.
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.mapError(unreachable),
    );
    if (response.status === 401) return yield* new UpstreamError({ reason: "unauthorized" });
    if (response.status >= 300 && response.status < 400) {
      return yield* unreachable();
    }
    return response;
  });
  const ask = Effect.fnUntraced(function* (id: number, method: string, params: unknown) {
    const response = yield* send("POST", { jsonrpc: "2.0", id, method, params });
    return { response, reply: yield* readReply(response, id) };
  });

  const opened = yield* ask(1, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "t3-code", version: "1" },
  });
  if (opened.reply.error !== undefined) return yield* new UpstreamError({ reason: "failed" });
  const initialized = decodeInitialized(opened.reply.result);
  if (Option.isNone(initialized)) return yield* unreachable();
  const sessionId = opened.response.headers[SESSION_HEADER];
  session = {
    "mcp-protocol-version": initialized.value.protocolVersion,
    ...(sessionId === undefined ? {} : { [SESSION_HEADER]: sessionId }),
  };
  if (sessionId !== undefined) {
    yield* Effect.addFinalizer(() =>
      send("DELETE").pipe(Effect.scoped, Effect.timeout("2 seconds"), Effect.ignore),
    );
  }
  yield* send("POST", { jsonrpc: "2.0", method: "notifications/initialized" });
  if (asked.method === "tools/list") {
    const tools: Array<Schema.Json> = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const { reply } = yield* ask(2 + page, "tools/list", cursor === undefined ? {} : { cursor });
      const list = decodeList(reply.result);
      if (Option.isNone(list)) return yield* new UpstreamError({ reason: "failed" });
      tools.push(...list.value.tools);
      cursor = list.value.nextCursor ?? undefined;
      if (cursor === undefined) break;
    }
    return { tools };
  }
  const { reply } = yield* ask(2, "tools/call", {
    name: asked.name,
    arguments: asked.arguments ?? {},
  });
  if (reply.error === undefined) return reply.result ?? {};
  // As the tool's own answer, so the agent can read what it got wrong.
  if (!isRpcError(reply.error)) return yield* new UpstreamError({ reason: "failed" });
  return { content: [{ type: "text", text: reply.error.message }], isError: true };
}, Effect.scoped);
