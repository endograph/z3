import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { EnvironmentAuth, ServerAuthInvalidCredentialError } from "../auth/EnvironmentAuth.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { McpInvocationContext } from "./McpInvocationContext.ts";
import { McpSessionRegistry } from "./McpSessionRegistry.ts";
import { __testing } from "./McpHttpServer.ts";
import * as ExternalMcpAccess from "./ExternalMcpAccess.ts";
import { makeExternalMcpResolver } from "./ExternalMcpAccess.ts";

const threadId = ThreadId.make("chief");
const projectId = ProjectId.make("chief-project");
// The resolver reads only identity, project, and deletion state.
const thread = {
  id: threadId,
  projectId,
  title: "Chief",
  deletedAt: null,
} as unknown as OrchestrationV2ThreadShell;

const request = (id = threadId, token = "client-token") =>
  HttpServerRequest.fromWeb(
    new Request("http://server.test/mcp", {
      headers: { authorization: `Bearer ${token}`, "x-t3-thread-id": id },
    }),
  );

const makeHarness = Effect.gen(function* () {
  let revoked = false;
  let exists = true;
  let allowed = true;
  let settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    enableAgentBrowserAccess: true,
    enableAgentDeviceAccess: false,
  };
  const layers = Layer.mergeAll(
    Layer.mock(McpSessionRegistry)({
      resolve: (token) =>
        Effect.succeed(
          token === "provider-token"
            ? {
                environmentId: EnvironmentId.make("chief-environment"),
                requestNamespace: "managed-session",
                thread: {
                  threadId: ThreadId.make("managed-thread"),
                  providerSessionId: "managed-session",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                },
                client: undefined,
                capabilities: new Set(["preview"] as const),
                issuedAt: 1,
              }
            : undefined,
        ),
    }),
    Layer.mock(EnvironmentAuth)({
      authenticateHttpRequest: (req) =>
        revoked || req.headers.authorization !== "Bearer client-token"
          ? Effect.fail(new ServerAuthInvalidCredentialError({}))
          : Effect.succeed({
              sessionId: AuthSessionId.make("chief-client"),
              subject: "chief",
              method: "bearer-access-token" as const,
              scopes: allowed ? [AuthOrchestrationOperateScope] : [],
            }),
    }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) => Effect.sync(() => (exists && id === threadId ? thread : null)),
    }),
    Layer.mock(ServerSettingsService)({ getSettings: Effect.sync(() => settings) }),
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("chief-environment")),
    }),
  );
  const resolve = yield* makeExternalMcpResolver.pipe(Effect.provide(layers));
  const middleware = yield* __testing.makeMcpAuthMiddleware.pipe(
    Effect.provide(ExternalMcpAccess.layer.pipe(Layer.provideMerge(layers))),
  );
  return {
    resolve,
    authenticate: (req: HttpServerRequest.HttpServerRequest) =>
      middleware(
        McpInvocationContext.pipe(
          Effect.map((scope) =>
            HttpServerResponse.empty({
              status: 204,
              headers: { "x-thread-id": scope.thread?.threadId ?? "" },
            }),
          ),
        ),
      ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, req)),
    reconnect: () => makeExternalMcpResolver.pipe(Effect.provide(layers)),
    revoke: () => {
      revoked = true;
    },
    deleteThread: () => {
      exists = false;
    },
    deny: () => {
      allowed = false;
    },
    overrideSettings: (next: ServerSettings) => {
      settings = next;
    },
  };
});

it.effect("binds an external client to an existing thread without a provider session", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness;
    const scope = yield* harness.resolve(request());
    expect(scope?.thread?.threadId).toBe(threadId);
    expect(scope?.thread?.providerInstanceId).toBe("external");
    expect([...scope!.capabilities]).toEqual([
      "orchestration",
      "worktree",
      "pull-requests",
      "preview",
    ]);
    const reconnected = yield* harness.reconnect();
    expect((yield* reconnected(request()))?.thread?.providerSessionId).toBe(
      scope?.thread?.providerSessionId,
    );
    expect(yield* harness.resolve(request(ThreadId.make("other-thread")))).toBeUndefined();
  }),
);

it.effect("rechecks credentials and thread existence on subsequent requests", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness;
    expect(yield* harness.resolve(request())).toBeDefined();
    harness.revoke();
    expect(yield* harness.resolve(request()).pipe(Effect.flip)).toBeInstanceOf(
      ServerAuthInvalidCredentialError,
    );
    const deleted = yield* makeHarness;
    expect(yield* deleted.resolve(request())).toBeDefined();
    deleted.deleteThread();
    expect(yield* deleted.resolve(request())).toBeUndefined();
  }),
);

it.effect("requires an operate scope and explicit bearer credential", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness;
    harness.deny();
    expect(yield* harness.resolve(request())).toBeUndefined();
    expect(
      yield* harness.resolve(
        HttpServerRequest.fromWeb(
          new Request("http://server.test/mcp", {
            headers: { "x-t3-thread-id": threadId, cookie: "t3=some-cookie" },
          }),
        ),
      ),
    ).toBeUndefined();
    expect(
      yield* harness.resolve(request(threadId, "wrong-token")).pipe(Effect.flip),
    ).toBeInstanceOf(ServerAuthInvalidCredentialError);
  }),
);

it.effect("honors live project browser and device overrides", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness;
    expect((yield* harness.resolve(request()))?.capabilities.has("preview")).toBe(true);
    harness.overrideSettings({
      ...DEFAULT_SERVER_SETTINGS,
      enableAgentBrowserAccess: true,
      enableAgentDeviceAccess: false,
      projectSettingsOverrides: {
        [projectId]: { enableAgentBrowserAccess: false, enableAgentDeviceAccess: true },
      },
    });
    expect([...(yield* harness.resolve(request()))!.capabilities]).toEqual([
      "orchestration",
      "worktree",
      "pull-requests",
      "device",
    ]);
  }),
);

it.effect("selects external authentication explicitly and preserves provider token scope", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness;
    const external = yield* harness.authenticate(request());
    expect(external.status).toBe(204);
    expect(external.headers["x-thread-id"]).toBe(threadId);
    const managed = yield* harness.authenticate(
      HttpServerRequest.fromWeb(
        new Request("http://server.test/mcp", {
          headers: { authorization: "Bearer provider-token" },
        }),
      ),
    );
    expect(managed.status).toBe(204);
    expect(managed.headers["x-thread-id"]).toBe("managed-thread");
    // A managed provider cannot select another thread by adding the external header.
    expect((yield* harness.authenticate(request(threadId, "provider-token"))).status).toBe(401);
    expect((yield* harness.authenticate(request(ThreadId.make("missing")))).status).toBe(401);
    const noThreadHeader = HttpServerRequest.fromWeb(
      new Request("http://server.test/mcp", {
        headers: { authorization: "Bearer client-token" },
      }),
    );
    expect((yield* harness.authenticate(noThreadHeader)).status).toBe(401);
    harness.revoke();
    expect((yield* harness.authenticate(request())).status).toBe(401);
  }),
);
