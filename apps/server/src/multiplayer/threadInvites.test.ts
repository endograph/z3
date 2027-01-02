import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthThreadWatchScope,
  type EnvironmentAuthorizationError,
  MCP_PEER_LINK_SOFTWARE_ID,
} from "@t3tools/contracts/auth";
import {
  EnvironmentId,
  CommandId,
  EventId,
  ProjectId,
  MessageId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { MemberId, NormalizedEmail, OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RpcScopeAuthorization, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { HIDDEN, makeCaptainWriter, SHOWN } from "../../testkit/captainThread.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { subscribeOrchestrationV2Thread } from "../ws.ts";
import { forFollower, isFollowerRead } from "../mcp/followerReads.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { runAs } from "./CurrentPerson.ts";
import * as Enrollment from "./Enrollment.ts";
import { MEMBER_SCOPES } from "./grants.ts";
import * as InvitedRpc from "./invitedRpc.ts";
import * as Multiplayer from "./Multiplayer.ts";
import * as MultiplayerStore from "./MultiplayerStore.ts";
import * as CommonsSignIn from "./CommonsSignIn.ts";
import {
  type DatabaseLayer,
  layerCommonsDatabase,
  layerWith,
  signInAs,
} from "./commons.testkit.ts";

const layer = layerWith();
const layerCommons = layerWith(layerCommonsDatabase);

const email = Schema.decodeSync(NormalizedEmail)("sam@example.com");
const shared = ThreadId.make("thread:shared");
const secret = ThreadId.make("thread:secret");
const projectId = ProjectId.make("project:invites");
const owner = {
  memberId: OWNER_MEMBER_ID,
  scopes: ["access:write", "orchestration:read"] as const,
};
const codex = ProviderInstanceId.make("codex");

const createThread = Effect.fnUntraced(function* (threadId: ThreadId, title: string) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  yield* threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId,
    title,
    modelSelection: { instanceId: codex, model: "gpt-test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "secret-branch",
    worktreePath: "/home/owner/secret-folder",
    createdBy: "user",
    creationSource: "web",
  });
});

const setUp = Effect.gen(function* () {
  const workspaceRoot = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
    prefix: "secret-root-",
  });
  yield* (yield* ProjectService.ProjectService).create({
    commandId: CommandId.make("create-project"),
    projectId,
    title: "Demo",
    workspaceRoot,
  });
  yield* createThread(shared, "Shared with Sam");
  yield* createThread(secret, "A secret title");
  const multiplayer = yield* Multiplayer.Multiplayer;
  const invited = yield* multiplayer.run(owner, {
    type: "thread.invite",
    threadId: shared,
    name: "Sam",
    email,
  });
  return { multiplayer, token: invited.token! };
});

const proof = { thumbprint: "device", consume: Effect.void };
const signIn = Effect.fnUntraced(function* (token: string, address: string = email) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const enrolled = yield* signInAs(address, proof, { inviteToken: token });
  expect(enrolled.threadId).toBe(shared);
  const browser = yield* auth.createBrowserSession(
    enrolled.pairingCredential,
    { deviceType: "desktop" },
    undefined,
    proof,
  );
  const { sessionCookieName: cookieName } = yield* auth.getDescriptor();
  const request = (path: string) =>
    HttpServerRequest.fromWeb(
      new Request(`https://box.example.com${path}`, {
        headers: { cookie: `${cookieName}=${browser.sessionToken}` },
      }),
    );
  const session = yield* auth.authenticateHttpRequest(request("/api/auth/session"));
  return { session, request, id: enrolled.memberId as MemberId };
});

const connect = (session: EnvironmentAuth.AuthenticatedSession) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      InvitedRpc.layer(
        session,
        RpcAuthorization.layer(session.scopes),
        subscribeOrchestrationV2Thread,
      ),
    );
    return yield* RpcTest.makeClient(WsRpcGroup, { flatten: true }).pipe(Effect.provide(context));
  });

const refusal = <A, E>(call: Effect.Effect<A, E> | Stream.Stream<A, E>) =>
  Effect.flip(Stream.isStream(call) ? Stream.runDrain(call) : call);

const write = Effect.fnUntraced(function* (threadId: ThreadId, id: string, item: object) {
  const now = yield* DateTime.now;
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make(`event:${id}`),
        type: "turn-item.updated",
        threadId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: codex,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(id),
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          title: null,
          status: "completed",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          ...item,
        } as OrchestrationV2TurnItem,
      },
    ],
  });
});

it.live("someone invited signs in with their email, and only with that one", () =>
  Effect.gen(function* () {
    const { token } = yield* setUp;
    const eve = Effect.flip(signIn(token, "eve@example.com"));
    expect(yield* eve).toMatchObject({ reason: "other_person" });
    // It says so, and that it takes more than the link.
    const { challenge, enroll } = yield* Enrollment.Enrollment;
    const { challengeToken, methods } = yield* challenge();
    expect(methods).toEqual(["email"]);
    expect(
      yield* Effect.flip(enroll({ challengeToken, inviteToken: token }, proof, undefined)),
    ).toMatchObject({
      required: "email",
    });
    const { session, request, id } = yield* signIn(token);
    expect(session.scopes).toEqual([AuthThreadWatchScope]);
    expect(MultiplayerStore.memberOfSession(session)).toBe(id);
    expect(id).not.toBe(OWNER_MEMBER_ID);

    // The link stays good for their other devices, and for nobody else.
    yield* signIn(token);
    expect(yield* eve).toMatchObject({ reason: "other_person" });

    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    yield* Effect.flip(auth.authenticateHttpRequest(request("/api/connect/anything")));
    // Browsers ask for the plain path, apps for the one that names its use.
    yield* auth.authenticateHttpRequest(request("/api/auth/websocket-ticket"));
    yield* auth.authenticateHttpRequest(request("/api/auth/websocket-ticket/rpc"));
    yield* Effect.flip(auth.authenticateHttpRequest(request("/api/auth/websocket-ticket/media")));
    yield* Effect.flip(auth.createBrowserSession(token, { deviceType: "desktop" }));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("a personal environment asks for an email only while someone is invited by it", () =>
  Effect.gen(function* () {
    const { multiplayer, token } = yield* setUp;
    const { flow } = yield* CommonsSignIn.CommonsSignIn;
    const start = flow!.start({ callback: "https://work.example.com/pair", thumbprint: "device" });
    yield* start;
    // It has no other people, whatever they bring.
    for (const inviteToken of [undefined, `z3e_${"a".repeat(43)}`]) {
      expect(
        yield* Effect.flip(signInAs(email, proof, inviteToken ? { inviteToken } : {})),
      ).toMatchObject({ reason: "link_invalid" });
    }
    const sql = yield* SqlClient.SqlClient;
    const [entry] = yield* sql<{ invite_id: string }>`SELECT invite_id FROM shared_thread_invites`;
    yield* multiplayer.run(owner, { type: "thread.access.remove", id: entry!.invite_id });
    expect(yield* Effect.flip(start)).toMatchObject({ reason: "not_invited" });
    yield* multiplayer.run(owner, { type: "thread.invite", threadId: secret, name: "Kim", email });
    expect(yield* Effect.flip(signInAs(email, proof, { inviteToken: token }))).toMatchObject({
      reason: "link_invalid",
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("only the owner of a commons is told that its address is missing", () =>
  Effect.gen(function* () {
    const access = Effect.fnUntraced(function* (
      origins: ReadonlyArray<string>,
      databaseLayer?: DatabaseLayer,
      config?: Record<string, string>,
    ) {
      return yield* Effect.gen(function* () {
        const { events } = yield* Multiplayer.Multiplayer;
        const event = yield* events(owner).pipe(
          Stream.filterMap((event) =>
            "canInvite" in event ? Result.succeed(event) : Result.fail(undefined),
          ),
          Stream.runHead,
        );
        const { canInvite, emailOriginMissing } = Option.getOrThrow(event);
        return { canInvite, emailOriginMissing };
      }).pipe(Effect.scoped, Effect.provide(layerWith(databaseLayer, config, undefined, origins)));
    });
    const commonsAt = (origins: ReadonlyArray<string>): DatabaseLayer =>
      Layer.effectDiscard(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          MultiplayerStore.recordShared(sql, origins),
        ).pipe(Effect.orDie),
      ).pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer))),
      );
    const quiet = { canInvite: false, emailOriginMissing: undefined };
    const able = { canInvite: true, emailOriginMissing: undefined };
    const missing = { canInvite: false, emailOriginMissing: true };
    const plain = ["http://box.example.com:3773"];
    const https = "https://commons.example.com";
    expect(yield* access([])).toEqual(quiet);
    expect(yield* access([https])).toEqual(able);
    // Of a commons, what it remembers counts.
    expect(yield* access([https], commonsAt([]))).toEqual(quiet);
    expect(yield* access([https], commonsAt(plain))).toEqual(missing);
    expect(yield* access([], commonsAt([...plain, https]))).toEqual(able);
    const withoutService = { T3CODE_BETA_PASS_ISSUER: "" };
    expect(yield* access([], commonsAt([https]), withoutService)).toEqual(quiet);
  }),
);

it.live("an invited session is refused on every method but those it needs to watch", () =>
  Effect.gen(function* () {
    const { token } = yield* setUp;
    const { session } = yield* signIn(token);
    const call = yield* connect(session);
    const allowed = new Set<string>(InvitedRpc.INVITED_RPC_METHODS);
    const tags = [...WsRpcGroup.requests.keys()].filter((tag) => !allowed.has(tag));
    expect(tags.length).toBeGreaterThan(200);
    const middleware = yield* Layer.build(
      InvitedRpc.layer(
        session,
        RpcAuthorization.layer(session.scopes),
        subscribeOrchestrationV2Thread,
      ),
    ).pipe(Effect.map(Context.get(RpcScopeAuthorization)));
    const answered = yield* Effect.filter(tags, (tag) =>
      middleware(Effect.succeed("answered" as never), {
        rpc: WsRpcGroup.requests.get(tag)!,
        payload: { threadId: shared },
      } as never).pipe(Effect.exit, Effect.map(Exit.isSuccess)),
    );
    expect(answered).toEqual([]);

    const other = { threadId: secret, itemId: TurnItemId.make("item") };
    const refused = [
      call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, { threadId: secret }),
      call(ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput, other),
      call(ORCHESTRATION_V2_WS_METHODS.getTurnItem, other),
      call(WS_METHODS.multiplayerRun, {
        type: "thread.watch",
        threadId: secret,
        action: "watch",
        through: 0,
      }),
      call(WS_METHODS.multiplayerRun, { type: "device.link" }),
      call(WS_METHODS.multiplayerRun, { type: "thread.link.create", threadId: shared }),
      call(WS_METHODS.assetsCreateUrl, {
        resource: { _tag: "workspace-file", threadId: shared, path: "README.md" },
      }),
      call(WS_METHODS.assetsCreateUrl, {
        resource: { _tag: "media-file", threadId: shared, path: "/etc/hosts" },
      }),
      call(WS_METHODS.assetsCreateUrl, {
        resource: { _tag: "attachment", attachmentId: "someone-elses" },
      }),
    ];
    for (const attempt of refused as ReadonlyArray<
      Effect.Effect<unknown, EnvironmentAuthorizationError>
    >) {
      expect(yield* refusal(attempt)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
      });
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("an invited person sees their thread, and nothing of what surrounds it", () =>
  Effect.gen(function* () {
    const { token, multiplayer } = yield* setUp;
    const { session, id } = yield* signIn(token);
    const call = yield* connect(session);
    yield* write(shared, "item:said", {
      type: "user_message",
      messageId: MessageId.make("message:said"),
      createdBy: "agent",
      creationSource: "web",
      senderThreadId: secret,
      inputIntent: "turn_start",
      text: "Look at this",
      attachments: [],
    });
    yield* write(shared, "item:asked", {
      type: "run_interrupt_request",
      message: "Stopped",
      stoppedBy: { threadId: secret, title: "A secret title" },
    });
    yield* write(secret, "item:secret", {
      type: "run_interrupt_result",
      message: "A secret message",
    });

    const first = <A, E>(stream: Stream.Stream<A, E>, count: number) =>
      Effect.map(Stream.runCollect(Stream.take(stream, count)), (items) => Array.from(items));
    const [shell] = yield* first(call(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {}), 1);
    const [thread] = yield* first(
      call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
        threadId: shared,
        afterSequence: 0,
        acceptBoundedSnapshot: true,
      }),
      1,
    );
    const config = yield* call(WS_METHODS.serverGetConfig, {});
    const people = yield* first(call(WS_METHODS.multiplayerSubscribe, {}), 2);

    expect(shell).toMatchObject({
      kind: "snapshot",
      snapshot: { threads: [{ id: shared }], projects: [{ title: "Demo" }] },
    });
    expect(thread).toMatchObject({
      kind: "snapshot",
      projection: { thread: { title: "Shared with Sam" } },
    });
    const items = (thread as Extract<OrchestrationV2ThreadStreamItem, { kind: "snapshot" }>)
      .projection.turnItems;
    expect(items.map((item) => item.id).sort()).toEqual(["item:asked", "item:said"]);
    expect(people).toMatchObject([
      { type: "invited", threadIds: [shared] },
      { type: "snapshot", people: { shared: false, me: id, members: [], canManage: false } },
    ]);
    expect(config.providers).toEqual([]);
    const all = JSON.stringify({ shell, thread, config, people });
    for (const hidden of [secret, "A secret", "secret-", "/home/owner", email]) {
      expect(all).not.toContain(hidden);
    }

    yield* call(WS_METHODS.multiplayerRun, {
      type: "thread.watch",
      threadId: shared,
      action: "watch",
      through: 0,
    });
    const [, watching] = yield* first(call(WS_METHODS.multiplayerSubscribe, {}), 2);
    expect(watching).toMatchObject({ watches: [{ threadId: shared }] });

    // The owner sees who can open what, a member no emails, and neither a new member.
    const [, access] = yield* first(multiplayer.events(owner), 2);
    expect(access).toMatchObject({
      type: "access",
      canShare: true,
      entries: [{ kind: "invited", name: "Sam", email, opened: true, threadId: shared }],
      contacts: [{ name: "Sam", email }],
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("an invited person gets of a captain only what its own chat shows", () =>
  Effect.gen(function* () {
    const { token } = yield* setUp;
    const { session } = yield* signIn(token);
    // Force the access watcher to start before the in-memory replay window.
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const call = yield* connect(session).pipe(
      Effect.provideService(ThreadManagementService.ThreadManagementService, {
        ...threads,
        getThreadEventSequence: () => Effect.succeed(-1),
      }),
    );
    const captain = makeCaptainWriter(shared);
    yield* captain.before;
    yield* captain.promote;
    yield* captain.work("first");

    const received = Array.from(
      yield* call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
        threadId: shared,
        requestCompletionMarker: true,
        acceptBoundedSnapshot: true,
        acceptDeferredWork: true,
        acceptDeferredTurns: true,
      }).pipe(
        Stream.tap((item) => (item.kind === "synchronized" ? captain.work("second") : Effect.void)),
        Stream.takeUntil((item) => JSON.stringify(item).includes("second-comment")),
        Stream.runCollect,
      ),
    );
    const snapshot = received.find((item) => item.kind === "snapshot");
    const live = received.filter((item) => item.kind === "event");
    const shell = yield* call(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {}).pipe(Stream.runHead);
    for (const shown of SHOWN) expect(JSON.stringify(snapshot)).toContain(shown);
    for (const shown of SHOWN.slice(1)) expect(JSON.stringify(live)).toContain(shown);
    expect(JSON.stringify({ received, shell })).not.toContain(HIDDEN);

    const read = (id: string) =>
      call(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
        threadId: shared,
        itemId: TurnItemId.make(id),
      });
    const told = yield* read("first-told");
    expect(JSON.stringify(told)).toContain("Told the user");
    expect(JSON.stringify(told)).not.toContain(HIDDEN);
    for (const id of ["first-thought", "first-command", "first-tool", "item:first-reply"]) {
      expect(yield* refusal(read(id))).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
    }
    expect(
      yield* refusal(
        call(ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput, {
          threadId: shared,
          itemId: TurnItemId.make("first-command"),
        }),
      ),
    ).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("an invited person gets nothing a captain hid once it is an ordinary thread again", () =>
  Effect.gen(function* () {
    const { token } = yield* setUp;
    const { session } = yield* signIn(token);
    const call = yield* connect(session);
    const captain = makeCaptainWriter(shared);
    yield* captain.before;
    yield* captain.promote;
    yield* captain.work("first");
    yield* captain.message("last", "assistant", "agent", `${HIDDEN} last words`);
    yield* captain.later;
    yield* captain.demote;
    const shell = yield* call(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {}).pipe(Stream.runHead);
    expect(JSON.stringify(shell)).not.toContain(HIDDEN);
    yield* captain.later;
    yield* captain.message("since", "assistant", "agent", "Since then");

    // While it is read, it is a captain a second time.
    const again = Effect.gen(function* () {
      yield* captain.later;
      yield* captain.promote;
      yield* captain.work("second");
      yield* captain.later;
      yield* captain.demote;
      yield* captain.later;
      yield* captain.message("end", "assistant", "agent", "At the end");
    });
    const received = Array.from(
      yield* call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
        threadId: shared,
        requestCompletionMarker: true,
        acceptBoundedSnapshot: true,
        acceptDeferredWork: true,
        acceptDeferredTurns: true,
      }).pipe(
        Stream.tap((item) => (item.kind === "synchronized" ? again : Effect.void)),
        Stream.takeUntil((item) => JSON.stringify(item).includes("At the end")),
        Stream.runCollect,
      ),
    );
    const snapshot = received.find((item) => item.kind === "snapshot");
    const live = received.filter((item) => item.kind === "event");
    for (const shown of [...SHOWN, "Since then"]) expect(JSON.stringify(snapshot)).toContain(shown);
    for (const shown of SHOWN.slice(1)) expect(JSON.stringify(live)).toContain(shown);
    expect(JSON.stringify(received)).not.toContain(HIDDEN);

    const read = (id: string) =>
      call(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
        threadId: shared,
        itemId: TurnItemId.make(id),
      });
    const told = yield* read("first-told");
    expect(JSON.stringify(told)).toContain("Told the user");
    expect(JSON.stringify(told)).not.toContain(HIDDEN);
    for (const id of ["first-thought", "first-command", "first-tool", "item:first-reply"]) {
      expect(yield* refusal(read(id))).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
    }
    expect(
      yield* refusal(
        call(ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput, {
          threadId: shared,
          itemId: TurnItemId.make("first-command"),
        }),
      ),
    ).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("removing someone ends their streams, sessions and sign-in at once", () =>
  Effect.gen(function* () {
    const { token, multiplayer } = yield* setUp;
    const { session, request, id } = yield* signIn(token);
    const call = yield* connect(session);
    const sql = yield* SqlClient.SqlClient;
    const [entry] = yield* sql<{ invite_id: string }>`SELECT invite_id FROM shared_thread_invites`;
    const received = yield* call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
      threadId: shared,
      requestCompletionMarker: true,
    }).pipe(
      Stream.tap((item) =>
        item.kind === "synchronized"
          ? multiplayer.run(owner, { type: "thread.access.remove", id: entry!.invite_id })
          : Effect.void,
      ),
      Stream.runCollect,
    );
    expect(Array.from(received, (item) => item.kind)).toEqual(["snapshot", "synchronized"]);

    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    yield* Effect.flip(auth.authenticateHttpRequest(request("/api/auth/session")));
    expect((yield* auth.listSessions()).filter(({ subject }) => subject === id)).toEqual([]);
    yield* Effect.flip(signIn(token));
    // A server that starts again reads the same rows; an access left in memory only would be back.
    expect(yield* sql`SELECT 1 FROM shared_thread_invites WHERE revoked_at IS NULL`).toHaveLength(
      0,
    );
    yield* refusal(call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, { threadId: shared }));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("archiving the thread ends reading it", () =>
  Effect.gen(function* () {
    const { token } = yield* setUp;
    const { session } = yield* signIn(token);
    const call = yield* connect(session);
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const received = yield* call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
      threadId: shared,
      requestCompletionMarker: true,
    }).pipe(
      Stream.tap((item) =>
        item.kind === "synchronized"
          ? threads.dispatch({
              type: "thread.archive",
              commandId: CommandId.make("archive"),
              threadId: shared,
            })
          : Effect.void,
      ),
      Stream.runCollect,
    );
    expect(Array.from(received, (item) => item.kind).slice(0, 2)).toEqual([
      "snapshot",
      "synchronized",
    ]);
    yield* refusal(call(ORCHESTRATION_V2_WS_METHODS.subscribeThread, { threadId: shared }));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const urls = { issuer: "https://box.example.com", resource: "https://box.example.com/mcp" };
const redirectUri = "http://localhost/callback";
const plainRequest = HttpServerRequest.fromWeb(new Request(urls.resource));

/** What the person's own environment does with a code to link to this one. */
const linkWith = Effect.fnUntraced(function* (code: string) {
  const oauth = yield* McpOAuth.McpOAuth;
  const client = yield* oauth.register({
    client_name: "Sam's laptop",
    redirect_uris: [redirectUri],
    software_id: MCP_PEER_LINK_SOFTWARE_ID,
  });
  const authorization = yield* oauth.validateAuthorization({
    urls,
    request: {
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: redirectUri,
      code_challenge: "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c",
      code_challenge_method: "S256",
    },
  });
  const redirect = yield* oauth.approve({
    request: plainRequest,
    authorization,
    decision: { _tag: "pairing-code", code, access: "read-only" },
  });
  return yield* oauth.exchangeCode({
    request: plainRequest,
    urls,
    token: {
      grant_type: "authorization_code",
      code: Redacted.make(new URL(redirect).searchParams.get("code") ?? ""),
      redirect_uri: redirectUri,
      client_id: client.clientId,
      code_verifier: Redacted.make("a".repeat(43) + "-verifier-for-tests"),
    },
  });
});

it.live("their own environment can follow the thread, and do nothing else", () =>
  Effect.gen(function* () {
    const { token, multiplayer } = yield* setUp;
    const { session } = yield* signIn(token);
    const call = yield* connect(session);
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const begin = Effect.map(
      call(WS_METHODS.multiplayerRun, {
        type: "link.begin",
        environmentId: "sams-laptop" as never,
        label: "Sam's laptop",
        access: "read-only",
      }),
      (result) => result.token!,
    );
    // Lost, the code signs nobody in.
    yield* Effect.flip(auth.createBrowserSession(yield* begin, { deviceType: "desktop" }));

    const { access_token } = yield* linkWith(yield* begin);
    const ask = (path: string, body: object) =>
      auth.authenticateMcpClient(
        HttpServerRequest.fromWeb(
          new Request(`https://box.example.com${path}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${access_token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
        ),
      );
    const tool = (name: string) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name },
    });
    expect(yield* ask("/mcp", tool("t3_thread_read"))).toMatchObject({ onlyThreads: [shared] });
    yield* Effect.flip(ask("/mcp", tool("t3_thread_send")));
    yield* Effect.flip(ask("/mcp", [tool("t3_thread_read"), tool("t3_thread_list")]));
    yield* Effect.flip(ask("/api/peer/anything", tool("t3_thread_read")));

    const sql = yield* SqlClient.SqlClient;
    const [entry] = yield* sql<{ invite_id: string }>`SELECT invite_id FROM shared_thread_invites`;
    const late = yield* begin;
    yield* multiplayer.run(owner, { type: "thread.access.remove", id: entry!.invite_id });
    yield* Effect.flip(ask("/mcp", tool("t3_thread_read")));
    expect(yield* Effect.flip(linkWith(late))).toBeDefined();
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("a member of a commons who was also invited signs in as the one their link says", () =>
  Effect.gen(function* () {
    const { token, multiplayer } = yield* setUp;
    const joinCommons = signInAs(email, proof);
    // The invitation to a thread lets nobody into the commons.
    yield* Effect.flip(joinCommons);

    const invite = { type: "member.invite", name: "Sam", email, keys: [], link: false } as const;
    const refusal = (name: string, link: boolean) =>
      Effect.flip(multiplayer.run(owner, { ...invite, name, link }));
    yield* multiplayer.run(owner, invite);
    expect(yield* refusal("Other Sam", false)).toMatchObject({
      detail: `${email} is already here as Sam. Use New link on them in People.`,
    });
    const member = yield* joinCommons;
    const sam = Effect.fnUntraced(function* (caller: Parameters<typeof multiplayer.people>[0]) {
      const { members } = yield* multiplayer.people(caller);
      return members.find(({ id }) => id === member.memberId);
    });
    expect(yield* sam(owner)).toMatchObject({ email });
    expect(yield* sam({ memberId: member.memberId, scopes: MEMBER_SCOPES })).not.toHaveProperty(
      "email",
    );
    // One email is one person, also with a link of their own, until they are removed.
    for (const link of [false, true]) {
      expect(yield* refusal("Other Sam", link)).toMatchObject({
        detail: `${email} is already here as Sam.`,
      });
    }
    expect(member.threadId).toBeUndefined();
    const invited = yield* signIn(token);
    expect(invited.id).not.toBe(member.memberId);
    expect(invited.session.scopes).toEqual([AuthThreadWatchScope]);
    expect((yield* MultiplayerStore.MultiplayerStore).member(invited.id)).toBeUndefined();
    yield* multiplayer.run(owner, { type: "member.remove", memberId: member.memberId });
    yield* multiplayer.run(owner, invite);
    expect((yield* joinCommons).memberId).not.toBe(member.memberId);
  }).pipe(Effect.scoped, Effect.provide(layerCommons)),
);

it.live("only the owner disconnects an app, and nothing else goes that way", () =>
  Effect.gen(function* () {
    const { multiplayer } = yield* setUp;
    const store = yield* MultiplayerStore.MultiplayerStore;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const issue = auth.issueMcpClientSession({
      label: "Claude",
      access: "read-only",
      peerLink: false,
      client: { deviceType: "bot" },
    });
    const app = yield* issue;
    const other = yield* issue;
    yield* store.bindAppSession(app.sessionId, { name: "Claude", canComment: false });
    const sam = MemberId.make("sam");
    yield* store.saveMember({ id: sam, name: "Sam", removed: false });
    const member = { memberId: sam, scopes: MEMBER_SCOPES };
    for (const person of [owner, member]) {
      expect((yield* multiplayer.people(person)).apps).toMatchObject([
        { sessionId: app.sessionId, name: "Claude" },
      ]);
    }
    const disconnect = { type: "app.disconnect", sessionId: app.sessionId } as const;
    yield* Effect.flip(multiplayer.run(member, disconnect));
    yield* Effect.flip(multiplayer.run(owner, { ...disconnect, sessionId: other.sessionId }));
    const sessions = yield* SessionStore.SessionStore;
    yield* sessions.verify(app.token);
    yield* multiplayer.run(owner, disconnect);
    yield* Effect.flip(sessions.verify(app.token));
    yield* sessions.verify(other.token);
    expect((yield* multiplayer.people(owner)).apps).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerCommons)),
);

it.live("members read what a commons is for, and someone invited to a thread does not", () =>
  Effect.gen(function* () {
    const { token, multiplayer } = yield* setUp;
    const { id } = yield* signIn(token);
    const invited = { memberId: id, scopes: [AuthThreadWatchScope] };
    const texts = { purpose: "Work on the web shop", instructions: "Ask before a release" };
    yield* multiplayer.run(owner, { type: "purpose.set", text: ` ${texts.purpose}\n` });
    yield* multiplayer.run(owner, { type: "instructions.set", text: texts.instructions });

    const sam = MemberId.make("sam");
    const store = yield* MultiplayerStore.MultiplayerStore;
    yield* store.saveMember({ id: sam, name: "Sam", removed: false });
    const member = { memberId: sam, scopes: MEMBER_SCOPES };
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const issue = Effect.fnUntraced(function* (person = member) {
      const device = yield* multiplayer.run(person, { type: "device.link" });
      return yield* auth.createBrowserSession(device.token!, { deviceType: "desktop" });
    });
    yield* issue();
    yield* issue();
    const [current, lost] = (yield* multiplayer.people(member)).devices!;
    if (!current || !lost) throw new Error("Missing member devices");
    const caller = { ...member, sessionId: current.sessionId };
    const action = { type: "device.revoke", sessionId: lost.sessionId } as const;
    expect((yield* multiplayer.people(caller)).devices).toHaveLength(2);
    yield* Effect.flip(multiplayer.run(caller, { ...action, sessionId: current.sessionId }));
    yield* Effect.flip(
      multiplayer.run({ ...caller, scopes: [AuthOrchestrationReadScope] }, action),
    );
    const other = { ...member, memberId: MemberId.make("other-member") };
    yield* store.saveMember({ id: other.memberId, name: "Other", removed: false });
    yield* issue(other);
    const [foreign] = (yield* multiplayer.people(other)).devices!;
    if (!foreign) throw new Error("Missing other member device");
    yield* Effect.flip(multiplayer.run(caller, { ...action, sessionId: foreign.sessionId }));
    expect((yield* multiplayer.people(other)).devices).toEqual([foreign]);
    yield* multiplayer.run(caller, action);
    expect((yield* multiplayer.people(caller)).devices?.map((d) => d.sessionId)).toEqual([
      current.sessionId,
    ]);
    expect(yield* multiplayer.people(member)).toMatchObject(texts);
    const enroll = {
      type: "link.begin",
      environmentId: EnvironmentId.make("other"),
      label: "Other",
      access: "read-only",
      enrollDevices: true,
    } as const;
    for (const memberId of [sam, OWNER_MEMBER_ID]) {
      yield* Effect.flip(
        multiplayer.run({ memberId, scopes: [AuthOrchestrationReadScope] }, enroll),
      );
    }
    const code = (yield* multiplayer.run(member, enroll)).token!;
    yield* linkWith(code);
    const [machine] = (yield* multiplayer.people(member)).links;
    expect(machine?.enrollDevices).toBe(true);
    const revoke = { type: "link.revoke", sessionId: machine!.sessionId } as const;
    yield* Effect.flip(multiplayer.run(owner, revoke));
    yield* Effect.flip(
      multiplayer.run({ memberId: sam, scopes: [AuthOrchestrationReadScope] }, revoke),
    );
    yield* multiplayer.run(member, revoke);
    expect((yield* multiplayer.people(member)).links).toEqual([]);
    yield* Effect.flip(multiplayer.run(member, { type: "purpose.set", text: "Mine" }));
    yield* Effect.flip(multiplayer.run(invited, { type: "purpose.set", text: "Mine" }));

    const told = yield* multiplayer.events(invited).pipe(Stream.take(2), Stream.runCollect);
    expect(JSON.stringify(Array.from(told))).not.toMatch(/web shop|before a release/);

    // Agents get the same: members' agents both texts, a link that only follows neither.
    const tools = yield* Layer.build(
      McpHttpServer.layerSharingToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      ),
    );
    const read = (onlyThreads?: ReadonlyArray<ThreadId>) =>
      Context.get(tools, McpServer.McpServer)
        .callTool({ name: "t3_sharing_read", arguments: {} })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId: "box" as never,
            requestNamespace: "client:link",
            thread: undefined,
            client: {
              sessionId: "link",
              label: "Sam's laptop",
              access: "read-only",
              ...(onlyThreads === undefined ? {} : { onlyThreads }),
            },
            capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
            issuedAt: 1,
          }),
          Effect.provideService(McpSchema.McpServerClient, {
            clientId: 1,
            protocolVersion: "2025-06-18",
            clientCapabilities: {},
            clientInfo: { name: "test", version: "1" },
            initializePayload: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
            getClient: Effect.die("unused"),
          }),
          runAs({ id: sam, name: "Sam" }),
          Effect.map(({ structuredContent }) => structuredContent),
        );
    expect(yield* read()).toMatchObject({ shared: true, ...texts });
    expect(yield* read([shared])).toEqual({ shared: true, people: [], guide: "" });
  }).pipe(Effect.scoped, Effect.provide(layerCommons)),
);

it("a followed thread is read without where it runs or what it belongs to", () => {
  const here = "box" as never;
  const reads = (params: object) => isFollowerRead([shared], here, "t3_thread_read", params);
  expect(reads({ threadId: shared, view: "messages" })).toBe(true);
  expect(reads({ threadId: shared, view: "activity" })).toBe(false);
  expect(reads({ threadId: shared, view: "messages", itemId: "item" })).toBe(false);
  expect(reads({ threadId: secret, view: "messages" })).toBe(false);
  expect(reads({ threadId: shared, view: "messages", environmentId: "other" })).toBe(false);

  const read = {
    thread: {
      threadId: shared,
      title: "Shared with Sam",
      branch: "secret-branch",
      worktreePath: "/home/owner",
      parentThreadId: secret,
      delegatedFrom: { threadId: secret },
      group: { title: "secret group" },
    },
    items: [{ text: "Hello", senderThreadId: secret }],
  };
  const told = JSON.stringify(forFollower(read));
  expect(told).toContain("Hello");
  expect(told).not.toMatch(/secret|home/);
  expect(forFollower(read)).not.toHaveProperty("thread.readOnly");
});
