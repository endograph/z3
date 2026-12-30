import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { MemberId } from "@t3tools/contracts/multiplayer";
import { PEER_LINK_GIT_HUBS_ROUTE, type GitBridgeSendInput } from "@t3tools/contracts/peerLink";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { liveThreadsLayer } from "../../mcp/McpToolAccess.testkit.ts";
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
  const bridge = Context.get(
    yield* PeerGitBridge.layer.pipe(
      Layer.provide(Layer.succeedContext(personal)),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(FetchHttpClient.layer),
      Layer.build,
    ),
    PeerGitBridge.PeerGitBridge,
  );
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
      bridge.send(input, Effect.void).pipe(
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
    expect((yield* Effect.flip(bridge.send(send, Effect.void))).message).toMatch(/approval/);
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
    expect((yield* Effect.flip(bridge.send(send, Effect.void))).message).toMatch(/identity/);
    // Dropping `.git` still matches the same canonical repoKey.
    yield* git(cwd, ["remote", "set-url", "origin", "https://forge.example.test/acme/app"]);
    yield* run(cwd, "commit", "--allow-empty", "-m", "next");
    const refreshed = yield* bridge.send(send, Effect.void);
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
    expect((yield* Effect.flip(bridge.send(send, Effect.void))).message).toMatch(/diverged/);
    expect((yield* approve({ ...send, targetBranch: "alternate" })).unreceivedBranches).toContain(
      "feature",
    );
    const incoming = yield* bridge.receive({ ...target, branch: "feature" }, Effect.void);
    expect([...incoming.flaggedFiles].sort()).toEqual([
      ".vscode/tasks.json",
      "AGENTS.md",
      "large",
      "link-to-agents",
    ]);
    expect(incoming.truncated).toBe(false);
    expect(incoming.commitCount).toBe(1);
    const again = yield* bridge.receive({ ...target, branch: "feature" }, Effect.void);
    expect(again.tipCommit).toBe(incoming.tipCommit);
    expect(again.localRef).not.toBe(incoming.localRef);
    const receivedAnchors = yield* git(cwd, [
      "for-each-ref",
      "--format=%(refname)",
      `refs/t3code/received/${linkedEnvironmentId}/${linkedProjectId}/`,
    ]);
    expect(receivedAnchors.split("\n")).toHaveLength(1);
    // Receiving a nested branch name (`feature/login`) after `feature` must not hit a ref D/F conflict.
    yield* run(work, "push", "origin", ":refs/heads/feature", "HEAD:refs/heads/feature/login");
    const nested = yield* bridge.receive({ ...target, branch: "feature/login" }, Effect.void);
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
    expect((yield* Effect.flip(bridge.send(send, Effect.void))).message).toMatch(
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
      const reverted = yield* bridge.receive({ ...target, branch: "reverted" }, Effect.void);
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
        (yield* Effect.flip(bridge.receive({ ...target, branch: "stolen" }, Effect.void))).message,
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
    expect((yield* bridge.send(send, Effect.void)).seeded).toBe(false);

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
    expect((yield* Effect.flip(bridge.send(send, Effect.void))).message).toMatch(/approval/);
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
      (yield* Effect.flip(bridge.receive({ ...target, branch: "bad" }, Effect.void))).message,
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
