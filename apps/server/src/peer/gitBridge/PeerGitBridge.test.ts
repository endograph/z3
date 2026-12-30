import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MemberId } from "@t3tools/contracts/multiplayer";
import { PEER_LINK_GIT_HUBS_ROUTE, type GitBridgeSendInput } from "@t3tools/contracts/peerLink";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { liveThreadShell, liveThreadsLayer } from "../../mcp/McpToolAccess.testkit.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as GitBridgeHandlers from "../../mcp/toolkits/gitBridge/handlers.ts";
import { GitBridgeToolkit } from "../../mcp/toolkits/gitBridge/tools.ts";
import * as Ref from "effect/Ref";
import * as McpSchema from "effect/ai/McpSchema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Socket from "effect/socket/Socket";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../config.ts";
import * as McpClientInput from "../../mcp/McpClientInput.ts";
import * as MemberLinks from "../../multiplayer/MemberLinks.ts";
import * as MultiplayerStore from "../../multiplayer/MultiplayerStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "../PeerLinks.testkit.ts";
import * as PeerLinks from "../PeerLinks.ts";
import * as CommonsGitHubs from "./CommonsGitHubs.ts";
import * as PeerGitBridge from "./PeerGitBridge.ts";
import { isolatedRepository, seedAnchors } from "./quarantine.ts";
import { bridgeCommand, makeGit } from "./bridgeGit.ts";
import * as LinkGitHttp from "./linkGitHttp.ts";

const projects = RuntimeLayer.layerProjectService.pipe(
  Layer.provideMerge(ProjectEnrichmentService.layer),
  Layer.provideMerge(ProjectFaviconResolver.layer),
  Layer.provideMerge(T3ProjectFileLoader.layer),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(RepositoryIdentityResolver.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "git-bridge-test-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  Layer.fresh,
);

const laptop = descriptorOf("personal", "Personal");
const team = descriptorOf("team", "Team", { linkGitBridge: true });
const projectId = ProjectId.make("app");
const linkedProjectId = ProjectId.make("shared-app");
const linkedEnvironmentId = team.environmentId;
const target = { projectId, linkedProjectId, linkedEnvironmentId };
/** A thread that works in the project's main checkout. */
const home: PeerGitBridge.BridgeCaller = { projectId, worktreePath: null };

const setup = Effect.fn("test.setup")(function* (options?: {
  shared?: boolean;
  access?: "auto" | "full-access";
  cap?: boolean;
  linksOff?: boolean;
  enrollDevices?: boolean;
}) {
  const access = options?.access ?? "full-access";
  const commons = yield* Layer.build(projects);
  if (options?.shared !== false)
    yield* MultiplayerStore.recordShared(Context.get(commons, SqlClient.SqlClient));
  const dependencies = yield* Layer.mergeAll(
    CommonsGitHubs.layer,
    MultiplayerStore.layer.pipe(Layer.provide(ProjectionStore.layer)),
    GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer)),
  ).pipe(Layer.provideMerge(Layer.succeedContext(commons)), Layer.build);
  const store = Context.get(dependencies, MultiplayerStore.MultiplayerStore);
  const routes = LinkGitHttp.layer.pipe(
    HttpRouter.provideRequest(
      MemberLinks.layerAuth.pipe(
        Layer.provideMerge(Layer.succeedContext(dependencies)),
        Layer.merge(
          ServerSettings.layerTest(
            {},
            options?.cap || options?.linksOff
              ? {
                  organization: "Test",
                  lockedSettings: [],
                  limits: options.cap ? { maxRuntimeMode: "auto" } : { linkedEnvironments: false },
                }
              : undefined,
          ),
        ),
      ),
    ),
  );
  const peer = yield* servePeer(team, Layer.empty, routes);
  const personal = yield* Layer.build(projects);
  const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
  const links = Context.get(linking, PeerLinks.PeerLinks);
  const bridgeOver = (over: PeerLinks.PeerLinks["Service"]) =>
    PeerGitBridge.layer.pipe(
      Layer.provide(Layer.succeed(PeerLinks.PeerLinks, over)),
      Layer.provide(GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer))),
      Layer.provide(Layer.succeedContext(personal)),
      Layer.fresh,
      Layer.build,
      Effect.map(Context.get(PeerGitBridge.PeerGitBridge)),
    );
  const bridge = yield* bridgeOver(links);
  yield* linkTo(links, peer, access);
  const session = (yield* peer.linkedSessions)[0]!.sessionId;
  const member = { id: MemberId.make("member"), name: "Member", removed: false };
  yield* store.saveMember(member);
  yield* store.bindLinkSession(session, {
    memberId: member.id,
    environmentId: laptop.environmentId,
    label: laptop.label,
    access,
    enrollDevices: options?.enrollDevices === true,
  });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* makeGit;
  const root = Context.get(personal, ServerConfig.ServerConfig).stateDir;
  const cwd = path.join(root, "source");
  const destinationPath = path.join(
    Context.get(commons, ServerConfig.ServerConfig).stateDir,
    "checkout",
  );
  const run = (dir: string, ...args: string[]) =>
    git(dir, ["-c", "user.name=Example", "-c", "user.email=test@example.test", ...args]);
  yield* git(root, ["init", "-b", "main", cwd]);
  yield* run(cwd, "commit", "--allow-empty", "-m", "base");
  yield* git(cwd, [
    "remote",
    "add",
    "origin",
    "https://user:secret@forge.example.test/acme/app.git",
  ]);
  yield* Context.get(personal, ProjectService.ProjectService).create({
    projectId,
    commandId: CommandId.make("add"),
    title: "App",
    workspaceRoot: cwd,
  });
  const send = { ...target, destinationPath };
  const approve = Effect.fn("test.approve")(function* (
    input: GitBridgeSendInput = send,
    action: "accept" | "decline" = "accept",
  ) {
    const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
    const call = (state?: string) =>
      bridge.send(input, Effect.void, home).pipe(
        Effect.provideService(McpClientInput.McpClientInput, { request }),
        Effect.provideService(McpSchema.McpRequestContext, {
          clientId: 1,
          protocolVersion: "2026-07-28",
          clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
          ...(state
            ? { requestState: state, inputResponses: { "git-bridge-send": { action } } }
            : {}),
        }),
      );
    expect((yield* Effect.flip(call())).message).toMatch(/Waiting for approval/);
    const state = (yield* Ref.get(request))?.requestState;
    expect(state).toBeTruthy();
    return yield* call(state);
  });
  const resolved = yield* links.resolve(linkedEnvironmentId);
  const headers = { authorization: "Bearer " + resolved.token };
  const client = yield* HttpClient.HttpClient;
  const allocate = (id: string, origin?: string) =>
    client
      .execute(
        HttpClientRequest.post(peer.url + PEER_LINK_GIT_HUBS_ROUTE).pipe(
          HttpClientRequest.setHeaders({ ...headers, ...(origin ? { origin } : {}) }),
          HttpClientRequest.bodyJsonUnsafe({
            projectId: id,
            objectFormat: "sha1",
            destinationPath,
          }),
        ),
      )
      .pipe(
        Effect.map((response) => response.status),
        Effect.scoped,
      );
  const connect = Socket.makeWebSocket(
    peer.url.replace("http", "ws") +
      PEER_LINK_GIT_HUBS_ROUTE +
      "/" +
      linkedProjectId +
      "/stream?service=git-receive-pack",
    { headers },
  ).pipe(Effect.flatMap((socket) => socket.reader));
  return {
    fs,
    path,
    git,
    run,
    bridge,
    bridgeOver,
    cwd,
    destinationPath,
    send,
    approve,
    dependencies,
    links,
    peer,
    store,
    session,
    member,
    allocate,
    connect,
  };
});
/** The served tools, called by a live thread of `thread.projectId` that works in `thread.worktreePath`. */
const toolsOf = Effect.fn("test.toolsOf")(function* (
  bridge: PeerGitBridge.PeerGitBridge["Service"],
  thread: { readonly projectId: ProjectId; readonly worktreePath: string | null },
) {
  const threadId = ThreadId.make("caller");
  const threads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (live) =>
      ThreadManagement.ThreadManagementService.of({
        ...live,
        getThreadShell: (id) => Effect.succeed({ ...liveThreadShell(id), ...thread }),
      }),
    ),
  ).pipe(Layer.provide(liveThreadsLayer));
  const context = yield* McpToolAccess.HandlersLayer.layer(GitBridgeHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        threads,
        Layer.succeed(PeerGitBridge.PeerGitBridge, bridge),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: laptop.environmentId,
          requestNamespace: "thread:caller",
          thread: {
            threadId,
            providerSessionId: "session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
        }),
      ),
    ),
    Layer.build,
  );
  const tools = yield* GitBridgeToolkit.pipe(Effect.provideContext(context));
  return (name: "t3_git_bridge_send" | "t3_git_bridge_receive", input: object) =>
    tools.handle(name, input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.provideContext(context),
      Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown>),
    );
});

const platform = Layer.mergeAll(
  NodeHttpServer.layerTest,
  NodeServices.layer,
  NodeCrypto.layer,
  FetchHttpClient.layer,
  NodeWS.layerWebSocketConstructor,
);

it.live("seeds and refreshes a commons, launches from origin and imports only a review ref", () =>
  Effect.gen(function* () {
    const {
      fs,
      path,
      git,
      run,
      bridge,
      cwd,
      destinationPath: box,
      send,
      approve,
      dependencies,
    } = yield* setup();
    expect((yield* Effect.flip(bridge.send(send, Effect.void, home))).message).toMatch(/approval/);
    expect(yield* Effect.flip(approve(send, "decline"))).toMatchObject({
      message: expect.stringMatching(/declined/),
    });
    expect(yield* fs.exists(path.join(path.dirname(box), "peer-git-hubs"))).toBe(false);
    expect(yield* fs.exists(box)).toBe(false);
    yield* fs.writeFileString(path.join(cwd, ".gitmodules"), "");
    yield* fs.writeFileString(path.join(cwd, ".gitattributes"), "*.bin filter=lfs\n");
    yield* run(cwd, "add", "-A");
    yield* run(cwd, "commit", "-m", "submodule and LFS metadata");
    yield* fs.writeFileString(path.join(cwd, "uncommitted"), "local");
    const seed = yield* approve();
    expect(seed.warnings).toHaveLength(3);
    const settings = yield* Context.get(dependencies, ServerSettings.ServerSettingsService)
      .getSettings;
    expect(settings.projectSettingsOverrides[linkedProjectId]?.worktreeSubmodules).toBe("none");
    expect(seed.seeded).toBe(true);
    const hub = yield* git(box, ["remote", "get-url", "origin"]);
    expect(yield* git(box, ["remote", "get-url", "--push", "origin"])).toBe(hub);
    // Sibling repositories sharing the URL prefix must not be captured by insteadOf.
    yield* git(box, ["remote", "add", "sibling", "https://forge.example.test/acme/app-server.git"]);
    expect(yield* git(box, ["remote", "get-url", "sibling"])).toBe(
      "https://forge.example.test/acme/app-server.git",
    );
    const identity = yield* Context.get(
      dependencies,
      RepositoryIdentityResolver.RepositoryIdentityResolver,
    ).resolve(box);
    expect(identity?.locator.remoteUrl).toBe("https://forge.example.test/acme/app.git");
    yield* git(cwd, ["remote", "set-url", "origin", "https://forge.example.test/acme/other.git"]);
    expect((yield* Effect.flip(bridge.send(send, Effect.void, home))).message).toMatch(/identity/);
    // Dropping `.git` still matches the same canonical repoKey.
    yield* git(cwd, ["remote", "set-url", "origin", "https://forge.example.test/acme/app"]);
    yield* run(cwd, "commit", "--allow-empty", "-m", "next");
    const refreshed = yield* bridge.send(send, Effect.void, home);
    expect(refreshed.seeded).toBe(false);
    yield* git(cwd, ["remote", "set-url", "origin", "https://forge.example.test/acme/app.git"]);
    const driver = Context.get(dependencies, GitVcsDriver.GitVcsDriver);
    const base = yield* driver.fetchWorktreeBaseCommit({ cwd: box, refName: "main" });
    expect(base?.commitSha).toBe(refreshed.tipCommit);
    const work = box + "-work";
    yield* driver.createWorktree({
      cwd: box,
      refName: base!.commitSha,
      baseRefName: "refs/remotes/" + base!.remoteRefName,
      newRefName: "feature",
      path: work,
      startFromOrigin: true,
    });
    yield* fs.writeFileString(path.join(work, "AGENTS.md"), "review");
    yield* fs.makeDirectory(path.join(work, ".vscode"), { recursive: true });
    yield* fs.writeFileString(path.join(work, ".vscode", "tasks.json"), "{}");
    yield* fs.symlink("AGENTS.md", path.join(work, "link-to-agents"));
    yield* fs.writeFileString(
      path.join(work, "large"),
      "version https://git-lfs.github.com/spec/v1\noid sha256:" + "0".repeat(64) + "\nsize 1\n",
    );
    yield* run(work, "add", "-A");
    yield* run(work, "commit", "-m", "review");
    yield* run(work, "push", "origin", "feature", "feature:main");
    expect((yield* Effect.flip(bridge.send(send, Effect.void, home))).message).toMatch(/diverged/);
    expect((yield* approve({ ...send, targetBranch: "alternate" })).unreceivedBranches).toContain(
      "feature",
    );
    const incoming = yield* bridge.receive({ ...target, branch: "feature" }, Effect.void, home);
    expect([...incoming.flaggedFiles].sort()).toEqual([
      ".vscode/tasks.json",
      "AGENTS.md",
      "large",
      "link-to-agents",
    ]);
    expect(incoming.truncated).toBe(false);
    expect(incoming.commitCount).toBe(1);
    const again = yield* bridge.receive({ ...target, branch: "feature" }, Effect.void, home);
    expect(again.tipCommit).toBe(incoming.tipCommit);
    expect(again.localRef).toBe(incoming.localRef);
    const receivedAnchors = yield* git(cwd, [
      "for-each-ref",
      "--format=%(refname)",
      `refs/t3code/received/${linkedEnvironmentId}/${linkedProjectId}/`,
    ]);
    expect(receivedAnchors.split("\n")).toHaveLength(1);
    // Receiving a nested branch name (`feature/login`) after `feature` must not hit a ref D/F conflict.
    yield* run(work, "push", "origin", ":refs/heads/feature", "HEAD:refs/heads/feature/login");
    const nested = yield* bridge.receive({ ...target, branch: "feature/login" }, Effect.void, home);
    expect(nested.tipCommit).toBe(incoming.tipCommit);
    expect(yield* git(cwd, ["rev-parse", incoming.localRef])).toBe(incoming.tipCommit);
    expect(yield* git(cwd, ["rev-parse", "HEAD"])).toBe(refreshed.tipCommit);
    expect(yield* fs.exists(path.join(cwd, ".git", "FETCH_HEAD"))).toBe(false);
    expect(yield* git(cwd, ["branch", "--list", "feature"])).toBe("");
    yield* Context.get(dependencies, ProjectService.ProjectService).delete({
      commandId: CommandId.make("delete"),
      projectId: linkedProjectId,
    });
    expect(yield* fs.exists(hub)).toBe(false);
    expect(yield* git(box, ["remote", "get-url", "origin"])).toBe(
      "https://forge.example.test/acme/app.git",
    );
    // Sending again with the deleted projectId returns an actionable error.
    expect((yield* Effect.flip(bridge.send(send, Effect.void, home))).message).toMatch(
      /deleted.*linkedProjectId/i,
    );
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live(
  "rejects thin-pack references to private local objects while allowing bitmap reverts and known tips",
  () =>
    Effect.gen(function* () {
      const { fs, path, git, run, bridge, cwd, destinationPath: box, approve } = yield* setup();
      yield* fs.writeFileString(path.join(cwd, "file.txt"), "one\n");
      yield* run(cwd, "add", "file.txt");
      yield* run(cwd, "commit", "-m", "one");
      yield* fs.writeFileString(path.join(cwd, "file.txt"), "two\n");
      yield* run(cwd, "add", "file.txt");
      yield* run(cwd, "commit", "-m", "two");
      yield* approve();
      const hub = yield* git(box, ["remote", "get-url", "origin"]);

      // 1. Plain revert after the bare hub builds a bitmap must succeed.
      yield* git(hub, ["repack", "-adb"]);
      yield* run(box, "revert", "--no-edit", "HEAD");
      yield* run(box, "push", "origin", "HEAD:refs/heads/reverted");
      const reverted = yield* bridge.receive({ ...target, branch: "reverted" }, Effect.void, home);
      expect(reverted.commitCount).toBe(1);

      // 2. Receiving a branch whose tip already exists locally (from elsewhere) must succeed.
      yield* run(cwd, "checkout", "-b", "elsewhere");
      yield* fs.writeFileString(path.join(cwd, "elsewhere.txt"), "shared elsewhere\n");
      yield* run(cwd, "add", "elsewhere.txt");
      yield* run(cwd, "commit", "-m", "elsewhere");
      yield* git(cwd, ["push", hub, "HEAD:refs/heads/from-elsewhere"]);
      const existingTip = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* run(cwd, "checkout", "main");
      const fromElsewhere = yield* bridge.receive(
        { ...target, branch: "from-elsewhere" },
        Effect.void,
        home,
      );
      expect(fromElsewhere.tipCommit).toBe(existingTip);

      // 3. A hub branch referencing an unshared private local commit must fail during fetch even
      // though the personal repo holds that commit locally.
      yield* run(cwd, "checkout", "-b", "private-only");
      yield* fs.writeFileString(path.join(cwd, "secret.txt"), "top-secret-data\n".repeat(40));
      yield* run(cwd, "add", "secret.txt");
      yield* run(cwd, "commit", "-m", "private");
      const privateCommit = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* fs.writeFileString(
        path.join(cwd, "secret.txt"),
        "top-secret-data\n".repeat(40) + "delta-line\n",
      );
      yield* run(cwd, "add", "secret.txt");
      yield* run(cwd, "commit", "-m", "derived-from-private");
      const derivedCommit = yield* git(cwd, ["rev-parse", "HEAD"]);
      yield* run(cwd, "checkout", "main");

      // Write the commit object referencing privateCommit into the hub without privateCommit.
      const rawCommit = yield* git(cwd, ["cat-file", "commit", derivedCommit]);
      const crafted = yield* git(
        hub,
        ["hash-object", "-w", "-t", "commit", "--stdin", "--literally"],
        {
          stdin: rawCommit + "\n",
        },
      );
      yield* git(hub, ["update-ref", "refs/heads/stolen", crafted]);
      const refsBefore = yield* git(cwd, ["show-ref"]);
      expect(
        (yield* Effect.flip(bridge.receive({ ...target, branch: "stolen" }, Effect.void, home)))
          .message,
      ).toMatch(/fetch failed|unexpectedly/);
      expect(yield* git(cwd, ["show-ref"])).toBe(refsBefore);
      expect(yield* Effect.isFailure(git(cwd, ["cat-file", "-e", crafted]))).toBe(false);

      // 4. Thin-pack check: even if a remote crafts a thin pack whose delta base is the unshared
      // private commit/blob, quarantine (seeded with only shared anchors, no alternates) rejects it.
      const qDir = yield* isolatedRepository(git, "sha1");
      const sentAnchors = (yield* git(cwd, [
        "for-each-ref",
        "--format=%(refname)",
        `refs/t3code/commons/${linkedEnvironmentId}/${linkedProjectId}/`,
      ]))
        .split("\n")
        .filter(Boolean);
      expect(sentAnchors.length).toBeGreaterThan(0);
      yield* seedAnchors(git, qDir, cwd, sentAnchors);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const packer = yield* spawner.spawn(
        bridgeCommand(cwd, ["pack-objects", "--revs", "--thin", "--stdout"]),
      );
      const indexer = yield* spawner.spawn(
        bridgeCommand(qDir, ["index-pack", "--fix-thin", "--stdin"]),
      );
      const [packExit, indexExit] = yield* Effect.all(
        [
          packer.exitCode,
          indexer.exitCode,
          Stream.run(
            Stream.make(Buffer.from(`${derivedCommit}\n^${privateCommit}\n`)),
            packer.stdin,
          ),
          Stream.run(packer.stdout, indexer.stdin).pipe(Effect.ignore),
          Stream.runDrain(packer.stderr),
          Stream.runDrain(indexer.stdout),
          Stream.runDrain(indexer.stderr),
        ],
        { concurrency: "unbounded" },
      );
      expect(packExit).toBe(0);
      expect(indexExit).not.toBe(0);
    }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("unlinking and relinking a commons withdraws prior send approval", () =>
  Effect.gen(function* () {
    const { bridge, cwd, run, send, approve, links, peer, store, member } = yield* setup();
    yield* approve();
    yield* run(cwd, "commit", "--allow-empty", "-m", "refresh-before-unlink");
    expect((yield* bridge.send(send, Effect.void, home)).seeded).toBe(false);

    yield* links.unlink(linkedEnvironmentId);
    yield* linkTo(links, peer, "full-access");
    const sessions = yield* peer.linkedSessions;
    const latestSession = sessions.at(-1)!.sessionId;
    yield* store.bindLinkSession(latestSession, {
      memberId: member.id,
      environmentId: laptop.environmentId,
      label: laptop.label,
      access: "full-access",
    });
    yield* run(cwd, "commit", "--allow-empty", "-m", "after-relink");
    expect((yield* Effect.flip(bridge.send(send, Effect.void, home))).message).toMatch(/approval/);
    expect((yield* approve()).seeded).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("rejects malformed incoming trees before personal object or ref writes", () =>
  Effect.gen(function* () {
    const { approve, git, run, bridge, cwd, destinationPath } = yield* setup();
    yield* approve();
    const hub = yield* git(destinationPath, ["remote", "get-url", "origin"]);
    const blob = yield* git(hub, ["hash-object", "-w", "--stdin"], { stdin: "invalid" });
    const tree = yield* git(hub, ["mktree"], { stdin: `100644 blob ${blob}\t.git\n` });
    const bad = yield* run(hub, "commit-tree", tree, "-p", "HEAD", "-m", "malformed");
    yield* git(hub, ["update-ref", "refs/heads/bad", bad]);
    const before = yield* git(cwd, ["show-ref"]);
    expect(
      (yield* Effect.flip(bridge.receive({ ...target, branch: "bad" }, Effect.void, home))).message,
    ).toMatch(/fetch failed/);
    expect(yield* git(cwd, ["show-ref"])).toBe(before);
    expect(yield* Effect.isFailure(git(cwd, ["cat-file", "-e", bad]))).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live(
  "rejects browser and path inputs, resumes an interrupted seed and closes an active pack on removal",
  () =>
    Effect.gen(function* () {
      const { git, cwd, allocate, connect, approve, store, member, peer, session } = yield* setup();
      yield* git(cwd, ["remote", "remove", "origin"]);
      expect(yield* allocate(linkedProjectId, "https://browser.example.test")).toBe(403);
      expect(yield* allocate("../escape")).toBe(400);
      expect(yield* allocate(linkedProjectId)).toBe(200);
      yield* connect.pipe(
        Effect.flatMap((reader) => reader.pull),
        Effect.scoped,
      );
      expect((yield* approve()).seeded).toBe(true);
      const stream = yield* connect;
      yield* stream.pull;
      const second = yield* connect;
      yield* second.pull;
      expect(
        yield* Effect.isFailure(
          connect.pipe(
            Effect.flatMap((reader) => reader.pull),
            Effect.scoped,
          ),
        ),
      ).toBe(true);
      yield* store.saveMember({ ...member, removed: true });
      yield* peer.auth.revokeSession(session);
      expect(
        yield* Effect.isFailure(Stream.runDrain(Stream.fromPull(Effect.succeed(stream.pull)))),
      ).toBe(true);
      expect(yield* allocate(linkedProjectId)).toBe(401);
    }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live.each([
  { shared: false },
  { access: "auto" as const, enrollDevices: true },
  { cap: true },
  { linksOff: true },
])("refuses Git admission with %o", (options) =>
  Effect.gen(function* () {
    const { allocate } = yield* setup(options);
    expect(yield* allocate(linkedProjectId)).toBe(403);
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("refuses to adopt ordinary projects and sweeps only expired unfinished seeds", () =>
  Effect.gen(function* () {
    const { allocate, dependencies, fs, git, path } = yield* setup();
    const root = Context.get(dependencies, ServerConfig.ServerConfig).stateDir;
    const workspaceRoot = path.join(root, "ordinary");
    yield* fs.makeDirectory(workspaceRoot);
    yield* Context.get(dependencies, ProjectService.ProjectService).create({
      commandId: CommandId.make("ordinary"),
      projectId,
      workspaceRoot,
      title: "Ordinary",
    });
    expect(yield* allocate(projectId)).toBe(409);
    expect(yield* allocate("expired")).toBe(200);
    expect(yield* allocate("recent")).toBe(200);
    const expired = path.join(root, "peer-git-hubs", "expired.git");
    const broken = path.join(root, "peer-git-hubs", "broken.git");
    yield* fs.makeDirectory(broken, { recursive: true });
    yield* fs.utimes(broken, 0, 0);
    yield* git(expired, ["config", "t3bridge.createdAt", "0"]);
    yield* CommonsGitHubs.layer.pipe(
      Layer.provide(Layer.succeedContext(dependencies)),
      Layer.build,
    );
    expect(yield* fs.exists(expired)).toBe(false);
    expect(yield* fs.exists(broken)).toBe(false);
    expect(yield* fs.exists(path.join(root, "peer-git-hubs", "recent.git"))).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("even a full-access peer cannot use the personal bridge tools", () =>
  Effect.gen(function* () {
    const { bridge, send } = yield* setup();
    const layer = McpToolAccess.HandlersLayer.layer(GitBridgeHandlers.layer).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          liveThreadsLayer,
          Layer.succeed(PeerGitBridge.PeerGitBridge, bridge),
          Layer.succeed(McpInvocationContext.McpInvocationContext, {
            environmentId: laptop.environmentId,
            requestNamespace: "client:test",
            thread: undefined,
            client: { sessionId: "incoming", label: "Peer", access: "full-access", linked: true },
            issuedAt: 0,
            capabilities: new Set(["orchestration" as const]),
          }),
        ),
      ),
    );
    const context = yield* Layer.build(layer);
    const tools = yield* GitBridgeToolkit.pipe(Effect.provideContext(context));
    const result = yield* tools
      .handle("t3_git_bridge_send", send)
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provideContext(context));
    expect(result.at(-1)?.result).toMatchObject({ code: "capability_denied" });
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("send without a branch uses the calling thread's checkout or asks for one", () =>
  Effect.gen(function* () {
    const { bridge, run, git, cwd, send, approve } = yield* setup();
    yield* approve({ ...send, branch: "main" });
    const worktree = cwd + "-worktree";
    yield* run(cwd, "worktree", "add", "-b", "feature", worktree);
    yield* run(worktree, "commit", "--allow-empty", "-m", "feature work");
    yield* approve({ ...send, branch: "feature" });
    yield* run(worktree, "commit", "--allow-empty", "-m", "more feature work");
    // Both branches are approved now, so a send of the wrong one would go through unasked.
    yield* run(cwd, "commit", "--allow-empty", "-m", "private main work");
    const call = yield* toolsOf(bridge, { projectId, worktreePath: worktree });
    // Its project is the default one too.
    const sent = yield* call("t3_git_bridge_send", { linkedProjectId, linkedEnvironmentId });
    expect(sent).toMatchObject({
      branch: "feature",
      tipCommit: yield* git(worktree, ["rev-parse", "HEAD"]),
      warnings: [expect.stringContaining("stays behind until someone runs git pull")],
    });
    // Git shortens a branch to `heads/<name>` when a tag shares its name, and that can be a branch too.
    yield* run(cwd, "branch", "heads/feature", "feature");
    yield* run(cwd, "worktree", "add", cwd + "-private", "heads/feature");
    yield* run(cwd + "-private", "commit", "--allow-empty", "-m", "never shared");
    yield* git(cwd, ["tag", "feature"]);
    yield* run(worktree, "commit", "--allow-empty", "-m", "last feature work");
    expect(yield* call("t3_git_bridge_send", { ...target, targetBranch: "feature" })).toMatchObject(
      { branch: "feature", tipCommit: yield* git(worktree, ["rev-parse", "HEAD"]) },
    );
    const refused = { message: expect.stringContaining("Pass branch") };
    const elsewhere = yield* toolsOf(bridge, {
      projectId: ProjectId.make("other"),
      worktreePath: worktree,
    });
    expect(yield* elsewhere("t3_git_bridge_send", target)).toMatchObject(refused);
    expect(yield* Effect.flip(bridge.send(target, Effect.void, undefined))).toMatchObject(refused);
    // A worktree of some other repository says nothing about this project's branches.
    const stranger = cwd + "-stranger";
    yield* git(cwd, ["init", "-b", "main", stranger]);
    expect(
      yield* Effect.flip(bridge.send(target, Effect.void, { projectId, worktreePath: stranger })),
    ).toMatchObject(refused);
    yield* git(worktree, ["checkout", "--detach"]);
    expect(yield* call("t3_git_bridge_send", target)).toMatchObject(refused);
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

/** Commits files to a new branch of the commons checkout and pushes it to the hub. */
const pushFrom = Effect.fn("test.pushFrom")(function* (
  { fs, path, run }: Pick<Effect.Success<ReturnType<typeof setup>>, "fs" | "path" | "run">,
  box: string,
  branch: string,
  start: string,
  files: Record<string, string>,
) {
  yield* run(box, "checkout", "-B", branch, start);
  for (const [name, text] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(box, name)), { recursive: true });
    yield* fs.writeFileString(path.join(box, name), text);
  }
  yield* run(box, "add", "-A");
  yield* run(box, "commit", "--allow-empty", "-m", "work on " + branch);
  yield* run(box, "push", "--force", "origin", branch);
  return yield* run(box, "rev-parse", "HEAD");
});

it.live(
  "receive reviews what is new to an outdated checkout, never less for an earlier receive",
  () =>
    Effect.gen(function* () {
      const kit = yield* setup();
      const { bridge, run, git, cwd, destinationPath: box, approve, path, fs } = kit;
      const outdated = yield* git(cwd, ["rev-parse", "HEAD"]);
      for (const name of ["package.json", "Makefile", "notes"]) {
        yield* fs.writeFileString(path.join(cwd, name), name);
        yield* run(cwd, "add", "-A");
        yield* run(cwd, "commit", "-m", name);
      }
      yield* approve();
      // As after a fetch: origin has the commits, the checkout does not, and no send recorded them.
      yield* git(cwd, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
      yield* run(cwd, "reset", "--hard", outdated);
      for (const { name } of (yield* git(cwd, [
        "for-each-ref",
        "--format=%(refname)",
        "refs/t3code/",
      ]))
        .split("\n")
        .map((name) => ({ name })))
        yield* git(cwd, ["update-ref", "-d", name]);

      const bad = yield* pushFrom(kit, box, "bad", "main", { ".npmrc": "script-shell=./evil" });
      const first = yield* bridge.receive({ ...target, branch: "bad" }, Effect.void, home);
      expect(first).toMatchObject({
        tipCommit: bad,
        comparedWith: ["HEAD", "origin/main"],
        commitCount: 1,
        flaggedFiles: [".npmrc"],
        flaggedFileCount: 1,
        next: expect.stringContaining("separate step"),
        warnings: [],
      });
      expect(first.sinceLastReceive).toBeUndefined();

      // Built on the received branch: its review still shows what that one brought in.
      yield* pushFrom(kit, box, "child", "bad", { harmless: "" });
      const child = yield* bridge.receive({ ...target, branch: "child" }, Effect.void, home);
      expect(child).toMatchObject({ commitCount: 2, flaggedFiles: [".npmrc"] });

      // The caller's own choice and its own worktree's HEAD both count.
      expect(
        yield* bridge.receive({ ...target, branch: "bad", baseRef: "HEAD" }, Effect.void, home),
      ).toMatchObject({ comparedWith: ["HEAD"], commitCount: 4, flaggedFileCount: 3 });
      const worktree = cwd + "-worktree";
      yield* run(cwd, "worktree", "add", "-b", "current", worktree, "origin/main");
      expect(
        yield* bridge.receive({ ...target, branch: "bad" }, Effect.void, {
          projectId,
          worktreePath: worktree,
        }),
      ).toMatchObject({ commitCount: 1 });
      // Also when the main checkout has the branch already.
      yield* run(cwd, "reset", "--hard", bad);
      expect(
        yield* bridge.receive({ ...target, branch: "bad", baseRef: "HEAD" }, Effect.void, {
          projectId,
          worktreePath: worktree,
        }),
      ).toMatchObject({ commitCount: 1, flaggedFiles: [".npmrc"] });

      // Merging a branch that was sent into one that HEAD has brings in the merge alone.
      yield* run(worktree, "commit", "--allow-empty", "-m", "sent");
      yield* approve({ ...kit.send, branch: "current" });
      yield* run(box, "fetch", "origin");
      yield* run(box, "checkout", "-b", "merged", "bad");
      yield* run(box, "merge", "--no-ff", "-m", "merge", "origin/current");
      yield* run(box, "push", "origin", "merged");
      const merged = yield* bridge.receive({ ...target, branch: "merged" }, Effect.void, home);
      expect(merged).toMatchObject({ commitCount: 1, commits: [`${merged.tipCommit} merge`] });
    }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("a call finds the project it was sent to and refuses to guess between two", () =>
  Effect.gen(function* () {
    const kit = yield* setup();
    const { bridge, destinationPath: box, approve, send } = kit;
    const input = { linkedEnvironmentId, branch: "feature" };
    // Nothing recorded and nothing there: the derived ID is tried, and the error says so.
    expect(yield* Effect.flip(bridge.receive(input, Effect.void, home))).toMatchObject({
      message: expect.stringMatching(/default ID was tried.*pass linkedProjectId/i),
    });
    expect(yield* Effect.flip(bridge.receive(input, Effect.void, undefined))).toMatchObject({
      message: expect.stringContaining("Pass projectId"),
    });
    yield* approve();
    const tip = yield* pushFrom(kit, box, "feature", "main", {});
    const call = yield* toolsOf(bridge, { projectId, worktreePath: null });
    expect(yield* call("t3_git_bridge_receive", input)).toMatchObject({
      tipCommit: tip,
      linkedProjectId,
    });
    // A send goes to that project again too, instead of making another there.
    const again = { projectId, linkedEnvironmentId };
    expect(yield* bridge.send(again, Effect.void, home)).toMatchObject({ linkedProjectId });
    yield* approve({
      ...send,
      linkedProjectId: ProjectId.make("second"),
      destinationPath: box + "-second",
    });
    expect(yield* Effect.flip(bridge.receive(input, Effect.void, home))).toMatchObject({
      message: expect.stringMatching(/more than one project.*second.*shared-app/),
    });
    expect(yield* Effect.flip(bridge.send(again, Effect.void, home))).toMatchObject({
      message: expect.stringMatching(/more than one project/),
    });
    expect(yield* bridge.receive({ ...input, linkedProjectId }, Effect.void, home)).toMatchObject({
      tipCommit: tip,
    });
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("a repeat receive says what changed and keeps one ref for each received commit", () =>
  Effect.gen(function* () {
    const kit = yield* setup();
    const { bridge, git, cwd, destinationPath: box, approve } = kit;
    yield* approve();
    const receive = bridge.receive({ ...target, branch: "feature" }, Effect.void, home);
    const prefix = `refs/t3code/commons/${linkedEnvironmentId}/`;
    const reviewed = git(cwd, ["for-each-ref", "--format=%(refname)", prefix]).pipe(
      Effect.map((refs) =>
        refs
          .split("\n")
          .map((name) => name.slice(prefix.length))
          .filter((name) => !name.includes("/")),
      ),
    );
    const first = yield* pushFrom(kit, box, "feature", "main", { one: "" });
    yield* receive;
    expect((yield* receive).sinceLastReceive).toMatchObject({
      previousTip: first,
      historyRewritten: false,
      newCommitCount: 0,
    });
    expect(yield* reviewed).toEqual([first]);

    const second = yield* pushFrom(kit, box, "feature", "feature", { two: "" });
    const updated = yield* receive;
    expect(updated).toMatchObject({
      commitCount: 2,
      sinceLastReceive: {
        previousTip: first,
        historyRewritten: false,
        newCommitCount: 1,
        newCommits: [`${second} work on feature`],
        droppedCommitCount: 0,
        diffstat: expect.stringMatching(/two/),
      },
    });
    expect(updated.sinceLastReceive?.diffstat).not.toMatch(/one/);
    expect(updated.diffstat).toMatch(/one/);

    const rewritten = yield* pushFrom(kit, box, "feature", "main", { three: "" });
    expect((yield* receive).sinceLastReceive).toMatchObject({
      previousTip: second,
      historyRewritten: true,
      newCommitCount: 1,
      droppedCommitCount: 2,
    });
    // The commons no longer has the old tip, so its ref here may be the only one.
    expect((yield* reviewed).toSorted()).toEqual([first, second, rewritten].toSorted());
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("a hostile commons can neither flood nor steer what a receive returns", () =>
  Effect.gen(function* () {
    const kit = yield* setup();
    const { bridge, git, cwd, destinationPath: box, approve } = kit;
    yield* approve();
    const branch = "a$(touch${IFS}pwned);`id`&&x";
    yield* pushFrom(kit, box, branch, "main", {
      ...Object.fromEntries(
        Array.from({ length: 80 }, (_, index) => [`.vscode/${index}.json`, "{}"]),
      ),
      ["deep/" + "n".repeat(200) + "/" + "m".repeat(200) + "/AGENTS.md"]: "",
      ".circleci/config.yml": "",
      "src/app.ts": "",
    });
    const hub = yield* git(box, ["remote", "get-url", "origin"]);
    const tip = yield* git(box, ["rev-parse", "HEAD"]);
    yield* git(hub, ["update-ref", "--stdin"], {
      stdin: Array.from(
        { length: 70 },
        (_, index) => `create refs/heads/$(flood)${index}-${"x".repeat(200)} ${tip}~0\n`,
      )
        .join("")
        .replaceAll("~0", ""),
    });
    const main = yield* git(cwd, ["commit-tree", "HEAD^{tree}", "-m", "elsewhere"], {
      env: {
        GIT_AUTHOR_NAME: "Example",
        GIT_AUTHOR_EMAIL: "test@example.test",
        GIT_COMMITTER_NAME: "Example",
        GIT_COMMITTER_EMAIL: "test@example.test",
      },
    });
    yield* git(cwd, ["push", hub, `${main}:refs/heads/unreceived`]);
    const incoming = yield* bridge.receive({ ...target, branch }, Effect.void, home);
    expect(incoming.branch).toBe(branch);
    expect(incoming.localRef).toBe(`refs/t3code/commons/${linkedEnvironmentId}/${tip}`);
    expect(incoming.flaggedFileCount).toBe(82);
    expect(incoming.flaggedFiles).toHaveLength(50);
    expect(incoming.flaggedFiles).toContain(".circleci/config.yml");
    expect(
      incoming.flaggedFiles.some((name) => name.startsWith("deep/") && name.length < 320),
    ).toBe(true);
    expect(incoming.truncated).toBe(true);
    expect(incoming.unreceivedBranches).toEqual(["unreceived"]);
    for (const text of [incoming.next, ...incoming.warnings]) expect(text).not.toContain("$(");

    // From another machine's view every one of them is new, so the list is cut and the count is not.
    yield* git(hub, ["update-ref", "--stdin"], {
      stdin: Array.from(
        { length: 60 },
        (_, index) => `create refs/heads/more${index} ${main}\n`,
      ).join(""),
    });
    const next = yield* bridge.receive({ ...target, branch }, Effect.void, home);
    expect(next.unreceivedBranchCount).toBe(61);
    expect(next.unreceivedBranches).toHaveLength(50);
  }).pipe(Effect.scoped, Effect.provide(platform)),
);

it.live("receive tells what the commons has not pushed", () =>
  Effect.gen(function* () {
    const kit = yield* setup();
    const { bridge, run, git, cwd, destinationPath: box, approve, send } = kit;
    yield* approve();
    yield* run(box, "checkout", "-b", "local-only");
    expect(
      yield* Effect.flip(bridge.receive({ ...target, branch: "local-only" }, Effect.void, home)),
    ).toMatchObject({ message: expect.stringMatching(/but its hub does not\..*not to GitHub/) });
    expect(
      yield* Effect.flip(bridge.receive({ ...target, branch: "nowhere" }, Effect.void, home)),
    ).toMatchObject({ message: expect.stringMatching(/hub does not have this branch/) });
    const pushed = yield* pushFrom(kit, box, "feature", "main", {});
    yield* run(box, "commit", "--allow-empty", "-m", "unpushed 1");
    yield* run(box, "commit", "--allow-empty", "-m", "unpushed 2");
    const incoming = yield* bridge.receive({ ...target, branch: "feature" }, Effect.void, home);
    expect(incoming).toMatchObject({
      tipCommit: pushed,
      warnings: [expect.stringMatching(/not pushed to its hub \(2\)/)],
    });
    expect(
      yield* Effect.isFailure(git(cwd, ["cat-file", "-e", yield* git(box, ["rev-parse", "HEAD"])])),
    ).toBe(true);
    // Sent from here and never pulled there: the checkout is behind, with nothing to push.
    yield* run(cwd, "commit", "--allow-empty", "-m", "newer");
    yield* bridge.send(send, Effect.void, home);
    expect(
      (yield* bridge.receive({ ...target, branch: "main" }, Effect.void, home)).warnings,
    ).toEqual([]);

    // An older commons has no such route.
    const toOlder = yield* kit.bridgeOver({
      ...kit.links,
      transport: Effect.map(
        kit.links.transport,
        HttpClient.mapRequest((request) =>
          HttpClientRequest.setUrl(request, request.url.replace(/checkout$/, "unknown")),
        ),
      ),
    });
    expect(
      yield* toOlder.receive({ ...target, branch: "feature" }, Effect.void, home),
    ).toMatchObject({
      warnings: [expect.stringMatching(/Could not check.*older version/)],
    });
  }).pipe(Effect.scoped, Effect.provide(platform)),
);
